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

export const TRI_VIEWS = Object.freeze(['run', 'wizard', 'overview']);

export const DENSITY_MODES = Object.freeze(['guided', 'workbench']);
export const ENTRY_ROLES = Object.freeze(['author', 'colleague']);
export const SUPPORTED_AGENT_HOSTS = Object.freeze([
  'antigravity',
  'claude-code',
  'codex',
  'workbuddy',
  'qoder',
  'kimi-code',
]);

const HOST_ALIASES = Object.freeze({
  claude: 'claude-code',
  'claude-code': 'claude-code',
  kimi: 'kimi-code',
  'kimi-code': 'kimi-code',
  codex: 'codex',
  workbuddy: 'workbuddy',
  qoder: 'qoder',
  antigravity: 'antigravity',
  agy: 'antigravity',
});

/**
 * 规范化跨宿主名称（claude -> claude-code，kimi -> kimi-code）。
 * @param {string} rawHost
 * @returns {string}
 */
export function normalizeAgentHost(rawHost) {
  const clean = String(rawHost ?? '').trim().toLowerCase();
  if (!clean) return 'antigravity';
  return HOST_ALIASES[clean] || clean;
}

/**
 * 根据实际 occupancyTokens 与 contextWindowTokens 计算真实上下文窗口占比（拒绝 40% 虚假硬编码）与水位阈值。
 * @param {number|null|undefined} occupancyTokens
 * @param {number|null|undefined} contextWindowTokens
 */
export function computeTrueWindowStats(occupancyTokens, contextWindowTokens) {
  if (
    occupancyTokens === null || occupancyTokens === undefined || occupancyTokens === '' || typeof occupancyTokens === 'boolean'
    || contextWindowTokens === null || contextWindowTokens === undefined || contextWindowTokens === '' || typeof contextWindowTokens === 'boolean'
  ) {
    return {
      known: false,
      windowRatioBp: 0,
      trueWindowPercent: null,
      watermarkLevel: 'unknown',
      displayPercentText: '暂缺',
    };
  }
  const occ = Number(occupancyTokens);
  const win = Number(contextWindowTokens);
  if (!Number.isFinite(occ) || !Number.isFinite(win) || occ < 0 || win <= 0) {
    return {
      known: false,
      windowRatioBp: 0,
      trueWindowPercent: null,
      watermarkLevel: 'unknown',
      displayPercentText: '暂缺',
    };
  }
  const ratio = Math.max(0, occ / win);
  const windowRatioBp = Math.round(ratio * 10000);
  const trueWindowPercent = Number((ratio * 100).toFixed(1));
  const watermarkLevel = ratio > 0.35
    ? 'high_watermark'
    : (ratio >= 0.25 ? 'caution' : 'normal');
  return {
    known: true,
    windowRatioBp,
    trueWindowPercent,
    watermarkLevel,
    displayPercentText: `${trueWindowPercent.toFixed(1)}%`,
  };
}

/**
 * v8 极简向导 / 深度工作台自适应密度决策矩阵。
 */
export function resolveInitialDensityState({
  search = '',
  envState = null,
  consumerLockMode = 'editable',
  entryRole = null,
  densityLockedByUser = null,
  handoffBundle = null,
  complexDataOrScripts = false,
  activeFleetOrPortfolio = false,
} = {}) {
  const qs = new URLSearchParams(String(search || '').startsWith('?') ? search : `?${search || ''}`);
  const explicitDensity = String(qs.get('density') || '').trim().toLowerCase();
  const explicitMode = String(qs.get('mode') || '').trim().toLowerCase();
  const urlRole = String(qs.get('role') || '').trim().toLowerCase();
  const urlScenario = String(qs.get('scenario') || '').trim().toLowerCase();
  const isAuthorUrlScenario = ['itsm', 'itsm_revision', 'travel', 'code_review', 'studio', 'launcher', 'scratch_quote', 'scratch_blank'].includes(urlScenario) || qs.has('handoff');
  const resolvedRole = (
    consumerLockMode === 'locked_consumer'
    || urlRole === 'colleague'
    || (urlRole !== 'author' && !isAuthorUrlScenario && entryRole === 'colleague')
  )
    ? 'colleague'
    : 'author';

  if (resolvedRole === 'colleague') {
    return {
      densityMode: 'guided',
      entryRole: 'colleague',
      lockedToGuided: true,
      densityAutoReason: 'colleague_locked',
    };
  }
  if (DENSITY_MODES.includes(explicitDensity)) {
    return {
      densityMode: explicitDensity,
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'explicit_url_density',
    };
  }
  if (explicitMode === 'architect') {
    return {
      densityMode: 'workbench',
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'explicit_url_mode',
    };
  }
  if (DENSITY_MODES.includes(densityLockedByUser)) {
    return {
      densityMode: densityLockedByUser,
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'user_locked',
    };
  }
  if (handoffBundle || qs.has('handoff')) {
    return {
      densityMode: 'workbench',
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'handoff_bundle',
    };
  }
  const hasComplexSignal = Boolean(
    complexDataOrScripts === true
    || (complexDataOrScripts && typeof complexDataOrScripts === 'object' && (
      Number(complexDataOrScripts.columns || 0) > 12
      || Number(complexDataOrScripts.bytes || 0) > 2 * 1024 * 1024
      || Boolean(complexDataOrScripts.hasScripts)
    )),
  );
  if (hasComplexSignal) {
    return {
      densityMode: 'workbench',
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'complex_data_or_scripts',
    };
  }
  if (activeFleetOrPortfolio || envState?.repoRole === 'portfolio') {
    return {
      densityMode: 'workbench',
      entryRole: 'author',
      lockedToGuided: false,
      densityAutoReason: 'active_fleet_or_portfolio',
    };
  }
  return {
    densityMode: 'guided',
    entryRole: 'author',
    lockedToGuided: false,
    densityAutoReason: 'default_guided',
  };
}

/**
 * 判断当前是否处于纯大白话消费/引导词汇模式（VocabularyGuard）。
 * @param {object} state
 * @returns {boolean}
 */
export function isPlainLanguageMode(state) {
  if (!state) return false;
  if (state.consumerLockMode === 'locked_consumer') return true;
  if (state.entryRole === 'colleague' || state.previewRole === 'colleague') return true;
  if (state.densityMode === 'guided' && state.vocabularyGuardEnabled !== false) return true;
  return false;
}

const PLAIN_VOCABULARY_RULES = Object.freeze([
  // 1. 通信协议与会话进程术语
  [/\b(?:ACP|JSONL)\s*(?:协议|流式|会话|轨道)?/gi, '智能协助对话'],
  [/\bSSE\b/gi, '实时进度'],
  [/\bDaemon\b/gi, '后台服务'],
  [/\bWAL\b/gi, '会话草稿记录'],
  [/\bSQLite\b/gi, '本地记录库'],
  [/\bToken\s*水位/gi, '对话篇幅负载'],
  // 2. 加密摘要与工作区标识
  [/\bSHA-?256\b/gi, '唯一指纹校验'],
  [/\bRootDigest\b/gi, '项目识别号'],
  [/\bsliceId\b/gi, '模块标识'],
  [/\btaskId\b/gi, '任务编号'],
  // 3. 扩展包与许可证工程词
  [/\bui-?packs?\b/gi, '功能增强组件'],
  [/\bSPDX\b/gi, '商用协议'],
  [/\bSBOM\b/gi, '组件清单'],
  [/\bGPL(?:-[0-9.]+)?\b|\bEPL(?:-[0-9.]+)?\b|\bAGPL(?:-[0-9.]+)?\b/gi, '受限协议'],
  [/\bskillpack\b/gi, '能力打包文件'],
  [/\beval[-_ ]?va[u]lt\/?/gi, '私密校验题库'],
  // 4. 编排状态与错误代码
  [/\bHTTP\s*502\b|\b502\s*Bad\s*Gateway\b/gi, '连接超时重试'],
  [/\b422\b/g, '校验拦截'],
  [/\bMD[-]UNFINALIZED\b/g, '未定稿版'],
  [/\bSYNTHETIC[_]SURROGATE_V1\b/g, '隐私仿真替身'],
  // 5. 内部目录路径与配置名
  [/\bapp[d]ata\/?/gi, '本地数据目录'],
  [/\.feed[b]ack\.json/gi, '错单反馈文件'],
  [/process\.[b]pmn/gi, '流程图文件'],
  [/\bnode_modules\b/gi, '系统组件目录'],
  // 6. 旧版/禁止称谓
  [/技能[组]/g, '技能族'],
  [/\u5b50\u4f53/g, '子任务'],
]);

const JARGON_AUDIT_REGEX = /(?:ACP|JSONL|Daemon|SHA-?256|RootDigest|ui-pack|SPDX|SBOM|eval[-_ ]?va[u]lt|SYNTHETIC[_]SURROGATE_V1|\.feed[b]ack\.json|MD[-]UNFINALIZED|process\.[b]pmn|app[d]ata\/|SQLite|\bWAL\b|\b502\b|Token\s*水位|技能[组])/gi;

/**
 * 扫描文本中残余的 8 类工程黑话/禁用词命中项。
 * @param {string} text
 * @returns {string[]}
 */
export function scanJargonHits(text) {
  const matches = String(text ?? '').match(JARGON_AUDIT_REGEX);
  return matches ? [...new Set(matches)] : [];
}

/**
 * 当处于大白话保护模式时自动清洗工程黑话为业务人话，同时消除中文间隔号 \u00b7。
 * @param {string} text
 * @param {object} state
 * @returns {string}
 */
export function applyVocabularyGuard(text, state) {
  let out = String(text ?? '').replaceAll('\u00b7', ' / ');
  if (!isPlainLanguageMode(state)) return out;
  for (const [pattern, replacement] of PLAIN_VOCABULARY_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * 同一资产双轨演进：从已发布正式版按需克隆隔离修订草稿（情况 A -> B），不伪造虚假用户提问气泡。
 */
export function startAssetIterationDraft(assetsList, assetId) {
  const list = Array.isArray(assetsList) ? assetsList : [];
  const target = list.find(a => a.assetId === assetId);
  if (!target) return { ok: false, asset: null };
  if (target.hasDraft) return { ok: true, asset: target, alreadyDrafting: true };
  const curVer = String(target.publishedVersion || 'v1.0');
  const m = /^v(\d+)\.(\d+)$/i.exec(curVer);
  const nextDraftVer = m ? `v${m[1]}.${Number(m[2]) + 1}` : `${curVer}.1`;
  target.draftVersion = nextDraftVer;
  target.hasDraft = true;
  target.activeTrack = 'draft';
  target.evalPassed = false;
  target.draftBaselineReadyNote = `已基于线上正式版 ${curVer} 克隆隔离修订工作台 (${nextDraftVer})；同事日常使用的 ${curVer} 运行不受影响。`;
  return { ok: true, asset: target, draftVersion: nextDraftVer };
}

/**
 * 放弃双轨修订草稿，平滑切回线上正式版视图并清理隔离草稿标记。
 */
export function discardAssetIterationDraft(assetsList, assetId) {
  const list = Array.isArray(assetsList) ? assetsList : [];
  const target = list.find(a => a.assetId === assetId);
  if (!target) return { ok: false, asset: null };
  target.hasDraft = false;
  target.draftVersion = null;
  target.activeTrack = 'published';
  target.evalPassed = false;
  target.draftBaselineReadyNote = null;
  return { ok: true, asset: target };
}

/**
 * 将验证通过的修订草稿升版为最新线上正式版，并收口同一资产行标签。
 */
export function promoteAssetDraftRelease(assetsList, assetId) {
  const list = Array.isArray(assetsList) ? assetsList : [];
  const target = list.find(a => a.assetId === assetId);
  if (!target) return { ok: false, asset: null };
  const nextPublished = target.draftVersion || target.publishedVersion || 'v1.0';
  target.publishedVersion = nextPublished;
  target.draftVersion = null;
  target.hasDraft = false;
  target.activeTrack = 'published';
  target.evalPassed = true;
  return { ok: true, asset: target, publishedVersion: nextPublished };
}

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

const LEGACY_OVERVIEW_TABS = new Set(['lifecycle', 'review', 'graph', 'runtime', 'guide', 'overview', 'monitor']);
const LEGACY_WIZARD_TABS = new Set(['wizard', 'guided', 'workbench']);
const VALID_DEV_TABS = new Set(['workbench', 'lifecycle', 'review', 'graph', 'runtime', 'guide']);

const TRANSIENT_OR_SECRET_SLICE_FIELDS = Object.freeze([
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

const TRANSIENT_OR_SECRET_ROOT_FIELDS = Object.freeze([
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

function hasAnyVerifiedRelease({ slices, currentRelease }) {
  if (currentRelease && currentRelease.slices && typeof currentRelease.slices === 'object') {
    for (const entry of Object.values(currentRelease.slices)) {
      if (entry && typeof entry.verifiedReleaseId === 'string' && entry.verifiedReleaseId.trim()) {
        return true;
      }
    }
  }
  if (Array.isArray(slices)) {
    return slices.some(s => Boolean(s && typeof s.verifiedReleaseId === 'string' && s.verifiedReleaseId.trim()));
  }
  if (slices && typeof slices === 'object') {
    return Object.values(slices).some(s => Boolean(s && typeof s.verifiedReleaseId === 'string' && s.verifiedReleaseId.trim()));
  }
  return false;
}

/**
 * 依据 URL 兼容书签、消费锁定态与已启用版本指针计算初始三态视图落点。
 */
export function resolveInitialTriView({
  search = '',
  envState = null,
  slices = null,
  currentRelease = null,
  consumerLockMode = 'editable',
  defaultTab = null,
  repoRole = null,
} = {}) {
  const qs = new URLSearchParams(String(search || '').startsWith('?') ? search : `?${search || ''}`);
  const urlMode = String(qs.get('mode') || '').trim().toLowerCase();
  const urlTab = String(qs.get('tab') || '').trim().toLowerCase();
  const urlRole = String(qs.get('role') || '').trim().toLowerCase();
  const urlScenario = String(qs.get('scenario') || '').trim().toLowerCase();
  const hasHandoff = Boolean(qs.get('handoff'));
  const rawTab = String(urlTab || defaultTab || '').trim().toLowerCase();

  if (urlRole === 'colleague') {
    return {
      triView: 'run',
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: null,
    };
  }

  if (hasHandoff) {
    return {
      triView: 'wizard',
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: null,
    };
  }

  if (urlScenario) {
    return {
      triView: urlScenario === 'studio' ? 'overview' : (urlScenario === 'daily' ? 'run' : 'wizard'),
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: null,
    };
  }

  if (urlMode === 'focus' && (!urlTab || LEGACY_WIZARD_TABS.has(urlTab))) {
    return {
      triView: 'wizard',
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: 'focus',
    };
  }

  if (rawTab && LEGACY_OVERVIEW_TABS.has(rawTab)) {
    const devTab = normalizeLegacyDevTab(rawTab);
    if (devTab === 'workbench' && urlMode === 'focus') {
      return {
        triView: 'wizard',
        developerDetailsExpanded: false,
        devDetailsActiveTab: 'workbench',
        legacyCompatMode: 'focus',
      };
    }
    return {
      triView: 'overview',
      developerDetailsExpanded: true,
      devDetailsActiveTab: devTab,
      legacyCompatMode: 'architect',
    };
  }

  if (urlMode === 'architect') {
    return {
      triView: 'overview',
      developerDetailsExpanded: true,
      devDetailsActiveTab: normalizeLegacyDevTab(rawTab || 'graph'),
      legacyCompatMode: 'architect',
    };
  }

  if (urlMode === 'focus' || (rawTab && LEGACY_WIZARD_TABS.has(rawTab))) {
    return {
      triView: 'wizard',
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: 'focus',
    };
  }

  if (consumerLockMode === 'locked_consumer') {
    return {
      triView: 'run',
      developerDetailsExpanded: false,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: null,
    };
  }

  const autoExpandPortfolio = repoRole === 'portfolio';
  if (hasAnyVerifiedRelease({ slices, currentRelease })) {
    return {
      triView: 'run',
      developerDetailsExpanded: autoExpandPortfolio,
      devDetailsActiveTab: 'workbench',
      legacyCompatMode: null,
    };
  }

  if (envState?.effectiveUiMode === 'architect' && autoExpandPortfolio) {
    return {
      triView: 'overview',
      developerDetailsExpanded: true,
      devDetailsActiveTab: 'review',
      legacyCompatMode: null,
    };
  }

  return {
    triView: 'wizard',
    developerDetailsExpanded: autoExpandPortfolio,
    devDetailsActiveTab: 'workbench',
    legacyCompatMode: null,
  };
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
 * 创建单切片完整向导状态，保留所有双游标隔离所需字段。
 */
export function createDefaultSliceState(overrides = {}) {
  const sliceId = normalizeSliceId(overrides.sliceId || overrides.displayName || 'primary-slice');
  const now = new Date().toISOString();
  return {
    sliceId,
    displayName: overrides.displayName || '① 主规则模块',
    orderIndex: Number.isFinite(overrides.orderIndex) ? overrides.orderIndex : 1,
    artifactKind: ARTIFACT_KINDS.includes(overrides.artifactKind) ? overrides.artifactKind : 'skill_assistant',
    subProfile: overrides.subProfile || null,
    carrierDetachedFromSkillRepo: Boolean(overrides.carrierDetachedFromSkillRepo),
    dependsOnSliceIds: Array.isArray(overrides.dependsOnSliceIds) ? [...overrides.dependsOnSliceIds] : [],
    contractVersion: Number.isFinite(overrides.contractVersion) ? overrides.contractVersion : 1,
    requiredUpstreamContracts: overrides.requiredUpstreamContracts && typeof overrides.requiredUpstreamContracts === 'object'
      ? { ...overrides.requiredUpstreamContracts }
      : {},
    needsReverify: Boolean(overrides.needsReverify),
    reverifyReason: overrides.reverifyReason || null,

    focusStep: overrides.focusStep || 'chat',
    sessionId: overrides.sessionId || `focus-${sliceId}`,
    sampleSourceMeta: overrides.sampleSourceMeta ? { ...overrides.sampleSourceMeta } : null,
    sampleText: typeof overrides.sampleText === 'string' ? overrides.sampleText : '',
    chatInput: typeof overrides.chatInput === 'string' ? overrides.chatInput : '',
    chatMessages: Array.isArray(overrides.chatMessages) ? overrides.chatMessages.map(m => ({ ...m })) : [],
    distilled: overrides.distilled ? { ...overrides.distilled } : null,
    skillTitle: overrides.skillTitle || overrides.displayName || '',

    runningStage: overrides.runningStage || null,
    jobId: overrides.jobId || null,
    runStatus: overrides.runStatus || 'idle',
    pauseSupplementDraft: typeof overrides.pauseSupplementDraft === 'string' ? overrides.pauseSupplementDraft : '',
    lastCheckpointCard: overrides.lastCheckpointCard ? { ...overrides.lastCheckpointCard } : null,
    theater: overrides.theater
      ? { ...overrides.theater }
      : {
          draft: { status: 'pending', note: '等待开始' },
          deterministic: { status: 'pending', note: '等待校验' },
          review: { status: 'pending', note: '等待复核', reworking: false },
          ready: { status: 'pending', note: '等待完成' },
        },
    liveBroadcast: overrides.liveBroadcast || '',
    techLogs: Array.isArray(overrides.techLogs) ? [...overrides.techLogs] : [],
    techLogExpanded: Boolean(overrides.techLogExpanded),

    decisionCard: overrides.decisionCard ? { ...overrides.decisionCard } : null,
    decisionAnswers: overrides.decisionAnswers && typeof overrides.decisionAnswers === 'object'
      ? { ...overrides.decisionAnswers }
      : {},
    lockedUserEdits: overrides.lockedUserEdits && typeof overrides.lockedUserEdits === 'object'
      ? { ...overrides.lockedUserEdits }
      : {},
    pendingConflictPrompts: Array.isArray(overrides.pendingConflictPrompts)
      ? overrides.pendingConflictPrompts.map(p => ({ ...p }))
      : [],
    legacyCarrierNotes: Array.isArray(overrides.legacyCarrierNotes)
      ? overrides.legacyCarrierNotes.map(n => ({ ...n }))
      : [],

    blindEvalItems: Array.isArray(overrides.blindEvalItems)
      ? overrides.blindEvalItems.map(item => ({ ...item }))
      : [
          {
            caseId: 'case-01',
            title: '边界测试 1：满足豁免条件的特批报销单（附审批截图）',
            note: '特批豁免边界核对',
            isSimulatedNegative: false,
            humanExpectedVerdict: null,
            lastActualVerdict: 'allow',
            baselinePassed: true,
          },
          {
            caseId: 'case-02',
            title: '边界测试 2：连续手撕出租车票无电子行程单',
            note: '拆分票据合规拦截核对',
            isSimulatedNegative: true,
            humanExpectedVerdict: null,
            lastActualVerdict: 'block',
            baselinePassed: false,
          },
          {
            caseId: 'case-03',
            title: '边界测试 3：因公改期机票改签费（附客户确认函）',
            note: '合理因公变更边界核对',
            isSimulatedNegative: false,
            humanExpectedVerdict: null,
            lastActualVerdict: 'allow',
            baselinePassed: true,
          },
        ],
    blindTested: Boolean(overrides.blindTested),
    baselineScore: overrides.baselineScore ? { ...overrides.baselineScore } : null,
    latestScore: overrides.latestScore ? { ...overrides.latestScore } : null,
    verificationCard: overrides.verificationCard ? { ...overrides.verificationCard } : null,
    activationResult: overrides.activationResult ? { ...overrides.activationResult } : null,

    verifiedReleaseId: overrides.verifiedReleaseId ?? null,
    draftDirty: Boolean(overrides.draftDirty),
    updatedAt: overrides.updatedAt || now,
  };
}

export function resolveInitialScreenMode({
  search = '',
  envState = null,
  persistedUiState = null,
  currentRelease = null,
  slices = null,
  consumerLockMode = 'editable',
  defaultTab = null,
  repoRole = null,
} = {}) {
  const qs = new URLSearchParams(String(search || '').startsWith('?') ? search : `?${search || ''}`);
  const isEmbed = qs.get('embed') === '1';
  const handoffId = qs.get('handoff') || null;
  const scenarioParam = String(qs.get('scenario') || '').trim().toLowerCase();
  const urlMode = String(qs.get('mode') || '').trim().toLowerCase();
  const urlTab = String(qs.get('tab') || '').trim().toLowerCase();
  const triResolved = resolveInitialTriView({
    search,
    envState,
    slices,
    currentRelease,
    consumerLockMode,
    defaultTab,
    repoRole,
  });

  if (isEmbed) {
    return {
      isEmbed: true,
      activeScreen: 'embed',
      activeScenario: scenarioParam || 'studio',
      handoffId,
      triResolved,
    };
  }
  if (handoffId) {
    return {
      isEmbed: false,
      activeScreen: 'project',
      activeScenario: scenarioParam || 'itsm',
      handoffId,
      triResolved: { ...triResolved, triView: 'wizard' },
    };
  }
  if (scenarioParam) {
    const isLauncher = scenarioParam === 'launcher';
    const isStudio = scenarioParam === 'studio';
    const isDaily = scenarioParam === 'daily';
    return {
      isEmbed: false,
      activeScreen: isLauncher ? 'launcher' : (isStudio ? 'overview' : (isDaily ? 'daily' : 'project')),
      activeScenario: scenarioParam,
      handoffId: null,
      triResolved: {
        ...triResolved,
        triView: isStudio ? 'overview' : (isDaily ? 'run' : 'wizard'),
      },
    };
  }

  // 若显式传入旧版视图参数或已存在非默认向导上下文/启用版本/待配置状态，保留直接落地行为
  const sliceList = Array.isArray(slices) ? slices : Object.values(slices || {});
  const hasInterruptedOrCustomSlice = sliceList.some(
    s => s && (s.runStatus === 'interrupted' || s.runStatus === 'paused' || s.draftDirty || (s.chatMessages || []).length > 0 || s.distilled || s.decisionCard),
  );
  const explicitSecurityAlert = envState?.securityTier === 'unconfigured' || persistedUiState?.securityTier === 'unconfigured';

  if (triResolved.triView === 'run') {
    return {
      isEmbed: false,
      activeScreen: 'daily',
      activeScenario: 'daily',
      handoffId: null,
      triResolved,
    };
  }
  if (triResolved.triView === 'overview') {
    return {
      isEmbed: false,
      activeScreen: 'overview',
      activeScenario: 'studio',
      handoffId: null,
      triResolved,
    };
  }

  // triView === 'wizard'
  const shouldOpenProject = Boolean(
    urlMode === 'focus'
    || LEGACY_WIZARD_TABS.has(urlTab)
    || persistedUiState?.activeScreen === 'project'
    || hasInterruptedOrCustomSlice
    || explicitSecurityAlert
  );

  return {
    isEmbed: false,
    activeScreen: shouldOpenProject ? 'project' : 'launcher',
    activeScenario: persistedUiState?.activeScenario || (shouldOpenProject ? 'classic_wizard' : 'launcher'),
    handoffId: null,
    triResolved,
  };
}

/**
 * 创建符合 studio-ui-state@2 契约的全局三态双游标状态对象（兼容 v8 三段式壳层扩展字段）。
 */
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
    layoutSummary: '工作台固定分四块：左栏管项目与执行引擎（可收成窄轨），顶栏按 ① 到 ⑤ 推进，中央是当前阶段工作区，最右栏是常驻待办体检单（窄屏时收成右侧图标）。',
    actionTip: '先确认左侧项目与左下角「执行引擎」已连上本机智能体，随时可点「新建项目」或「导入既有目录」切换工作区。',
    missingEnvActionTip: '当前还缺少运行所需的智能体或核心工作流扩展，点下方「一键安装缺失组件」先看清单与目标目录，确认后自动装好即可；暂不安装也可先收起提醒直接开聊。',
    primarySelector: '[data-testid="env-pill-btn"]',
    highlightSelectors: Object.freeze([
      '[data-testid="env-pill-btn"]',
    ]),
    zoneSelectors: Object.freeze([
      '[data-testid="agent-sidebar"]',
      '[data-testid="studio-module-tabs"]',
      '[data-testid="clean-shell-host"]',
      '[data-testid="clean-right-progress-rail"]',
    ]),
  }),
  Object.freeze({
    id: 'step_dialogue',
    stepNum: 2,
    totalSteps: 6,
    targetTab: 'dialogue',
    title: '① 构想与对话：把想法或现有材料聊清楚',
    layoutSummary: '中央用于与智能体实时对话和预览文档，点会话栏「项目文件」可随时展开或收起左侧文件树。',
    actionTip: '在下方输入框直接说出你要做什么，也可点击左侧文件做 @ 引用；聊清方向后，再点右上角「初始化项目追溯配置」或进入「需求清单」。',
    configuredActionTip: '在下方输入框直接说出你要做什么，也可以点击左侧文件做 @ 引用；聊清方向后，点顶栏右侧「前往需求清单 ›」进入方案设计。',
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
    title: '② 方案设计：管清需求条目，看懂全局关联',
    layoutSummary: '这一步包含两张视图：「需求清单」顶部筛选与新建、中央台账表点行即可审阅批注；切到「制品图谱」可左看依赖关系图、右读联动正文。',
    actionTip: '点「＋ 新增需求」记下新想法，或点击任意一行审阅拍板；想看文档全局依赖并按推荐顺序审阅，点顶栏「制品图谱」。',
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
    title: '④ 测试与盲测：拿实测绿灯验收，不靠嘴说',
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
    title: '⑤ 试用与发布：收口交付，记住最右边的导航清单',
    layoutSummary: '中央自上而下依次为发布状态（上线后开启双轨与反馈回收）、离线分发打包、底部正式发布门禁；最右栏是贯穿全流程的常驻体检清单。',
    actionTip: '实测全绿后即可在下方批准正式版或打包给同事试用。关掉引导后，以后忘了下一步点哪，直接看最右栏未打勾条目，点它就能直达对应按钮。',
    primarySelector: '[data-testid="clean-right-progress-rail"]',
    highlightSelectors: Object.freeze([
      '[data-testid="clean-dual-track-card"]',
      '[data-testid="clean-skillpack-card"]',
      '[data-testid="clean-right-progress-rail"]',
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

export function createDefaultNavigationState({
  rootDigest = '0000000000000000',
  slices = null,
  currentRelease = null,
  consumerLockMode = 'editable',
  securityTier = 'public',
  sandboxStatus = { tier: 'kernel_enforced', reason: null },
  hasWorkspaceCopyIsolation = true,
  search = '',
  envState = null,
  defaultTab = null,
  repoRole = null,
  entryRole = null,
  densityLockedByUser = null,
  handoffBundle = null,
  persistedUiState = null,
} = {}) {
  const wizardBySlice = {};
  const seedList = Array.isArray(slices) && slices.length > 0
    ? slices
    : [createDefaultSliceState({ sliceId: 'primary-slice', displayName: envState?.activeProjectName || '① 主规则模块' })];

  seedList.forEach((rawSlice, idx) => {
    const normalizedId = normalizeSliceId(rawSlice.sliceId || rawSlice.displayName || `slice-${idx + 1}`);
    const releaseEntry = currentRelease?.slices?.[normalizedId];
    wizardBySlice[normalizedId] = createDefaultSliceState({
      ...rawSlice,
      sliceId: normalizedId,
      orderIndex: rawSlice.orderIndex ?? (idx + 1),
      verifiedReleaseId: rawSlice.verifiedReleaseId ?? releaseEntry?.verifiedReleaseId ?? null,
      contractVersion: rawSlice.contractVersion ?? releaseEntry?.contractVersion ?? 1,
      requiredUpstreamContracts: rawSlice.requiredUpstreamContracts ?? releaseEntry?.requiredUpstreamContracts ?? {},
    });
  });

  const sliceIds = Object.keys(wizardBySlice);
  const firstId = sliceIds[0] || null;
  const screenResolved = resolveInitialScreenMode({
    search,
    envState,
    persistedUiState,
    currentRelease,
    slices: wizardBySlice,
    consumerLockMode,
    defaultTab,
    repoRole,
  });
  const resolved = screenResolved.triResolved;
  const densityResolved = resolveInitialDensityState({
    search,
    envState,
    consumerLockMode,
    entryRole: entryRole || persistedUiState?.entryRole || null,
    densityLockedByUser: densityLockedByUser || persistedUiState?.densityLockedByUser || null,
    handoffBundle,
    activeFleetOrPortfolio: repoRole === 'portfolio',
  });

  const firstVerifiedSlice = Object.values(wizardBySlice).find(s => Boolean(s.verifiedReleaseId));
  const initialPipelineToggles = {};
  for (const node of DEFAULT_PIPELINE_NODES) {
    initialPipelineToggles[node.id] = node.enabled;
  }

  return {
    schemaVersion: 2,
    rootDigest: /^[a-f0-9]{16,64}$/.test(String(rootDigest || '')) ? rootDigest : '0000000000000000',
    savedAt: new Date().toISOString(),
    triView: resolved.triView,
    developerDetailsExpanded: resolved.developerDetailsExpanded,
    consumerLockMode: consumerLockMode === 'locked_consumer' ? 'locked_consumer' : 'editable',
    securityTier: ['intranet', 'public', 'unconfigured'].includes(securityTier) ? securityTier : 'public',
    sandboxStatus: sandboxStatus || { tier: 'kernel_enforced', reason: null },
    hasWorkspaceCopyIsolation: Boolean(hasWorkspaceCopyIsolation),
    pipelineNodeToggles: initialPipelineToggles,
    activeWizardSliceId: firstId,

    // v8 扩展可选字段（向后兼容 v7 schemaVersion: 2）
    activeScreen: screenResolved.activeScreen,
    activeScenario: screenResolved.activeScenario,
    isEmbed: screenResolved.isEmbed,
    sidebarCollapsed: Boolean(persistedUiState?.sidebarCollapsed),
    rightCanvasOpen: persistedUiState?.rightCanvasOpen !== false,
    rightTab: persistedUiState?.rightTab || 'report',
    entryRole: densityResolved.entryRole,
    previewRole: persistedUiState?.previewRole || 'author',
    densityMode: densityResolved.densityMode,
    densityLockedByUser: persistedUiState?.densityLockedByUser || null,
    densityAutoReason: densityResolved.densityAutoReason,
    vocabularyGuardEnabled: true,
    onboarding: normalizeOnboardingState(persistedUiState?.onboarding),
    returnedSampleTodo: persistedUiState?.returnedSampleTodo ? { ...persistedUiState.returnedSampleTodo } : null,
    dailyBatchDisposition: persistedUiState?.dailyBatchDisposition ? { ...persistedUiState.dailyBatchDisposition } : null,
    handoffReceipt: persistedUiState?.handoffReceipt ? { ...persistedUiState.handoffReceipt } : null,
    workbenchCursor: {
      activeTurnIdx: null,
      rightTab: 'report',
      activeUiPackPrompt: null,
      ...(persistedUiState?.workbenchCursor || {}),
    },
    taskBoardCursor: {
      selectedTaskId: 'm3',
      selectedSessionId: 'batch-5',
      ...(persistedUiState?.taskBoardCursor || {}),
    },

    overviewCursor: {
      inspectedSliceId: firstId,
      highlightedEdge: null,
      devDetailsActiveTab: resolved.devDetailsActiveTab,
    },
    dailyRunCursor: {
      activeRunSliceId: firstVerifiedSlice?.sliceId || firstId,
      activeBatchJobId: null,
      pinnedBatchReleaseId: firstVerifiedSlice?.verifiedReleaseId || null,
      batchProgress: { completed: 0, total: 20, status: 'idle' },
      selectedBundleId: 'bundle-2026-11-hd',
      selectedFindingId: 'f-1',
      selectedDocPage: 'pdf-p1',
      subView: firstVerifiedSlice?.artifactKind === 'internal_webapp' || firstVerifiedSlice?.artifactKind === 'hybrid_skill_webapp'
        ? 'webapp'
        : (firstVerifiedSlice?.artifactKind === 'process_governance' ? 'process' : 'audit'),
      signoffStatus: '待复核',
      signoffNote: '',
      signoffLedger: [],
    },
    wizardBySlice,
  };
}

/**
 * 切换顶栏三态主视图，严格保持编辑游标、草稿和在途跑批版本锁不受干扰。
 */
export function switchTriView(navState, nextView) {
  if (!TRI_VIEWS.includes(nextView)) return navState;
  navState.triView = nextView;
  return navState;
}

/**
 * 总览点选模块卡片：仅更新 overviewCursor，绝对不修改 activeWizardSliceId 或任何向导草稿。
 */
export function inspectSliceInOverview(navState, sliceId, edge = null) {
  const normalized = normalizeSliceId(sliceId);
  if (!navState.overviewCursor) {
    navState.overviewCursor = { inspectedSliceId: null, highlightedEdge: null, devDetailsActiveTab: 'workbench' };
  }
  navState.overviewCursor.inspectedSliceId = normalized;
  if (edge !== undefined) {
    navState.overviewCursor.highlightedEdge = edge;
  }
  return navState;
}

/**
 * 唯一显式更新向导编辑目标并切回规则向导视图的入口。
 */
export function editSliceInWizard(navState, sliceId) {
  const normalized = normalizeSliceId(sliceId);
  if (navState.wizardBySlice?.[normalized]) {
    navState.activeWizardSliceId = normalized;
  }
  navState.triView = 'wizard';
  return navState;
}

/**
 * 向导第 1～2 步无损切换业务形态：完整保留对话材料、样本轮廓与已人工锁定红线。
 */
export function switchSliceKindLossless(navState, sliceId, nextKind) {
  const normalized = normalizeSliceId(sliceId);
  const slice = navState?.wizardBySlice?.[normalized];
  if (!slice || !ARTIFACT_KINDS.includes(nextKind)) return { ok: false, slice: null };
  if (navState.consumerLockMode === 'locked_consumer') {
    return { ok: false, error: '当前处于只读锁定模式，禁止切换形态。' };
  }

  const prevKind = slice.artifactKind;
  if (prevKind === nextKind) return { ok: true, slice };

  if (
    (prevKind === 'skill_assistant' || prevKind === 'hybrid_skill_webapp')
    && (nextKind === 'internal_webapp' || nextKind === 'process_governance')
  ) {
    slice.legacyCarrierNotes = [
      ...(slice.legacyCarrierNotes || []),
      {
        fromKind: prevKind,
        text: `已从「${getArtifactKindLabel(prevKind)}」无损切换至「${getArtifactKindLabel(nextKind)}」，原载体专用说明已转入备忘并脱离技能托管载体目录。`,
        migratedAt: new Date().toISOString(),
      },
    ];
    slice.carrierDetachedFromSkillRepo = true;
  } else {
    slice.carrierDetachedFromSkillRepo = false;
  }

  slice.artifactKind = nextKind;
  slice.draftDirty = true;
  slice.updatedAt = new Date().toISOString();
  return { ok: true, slice };
}

/**
 * 仅放弃当前切片的未保存草稿，绝不波及其他并行模块草稿。
 */
export function discardSliceDraft(navState, sliceId, baselineMap = {}) {
  const normalized = normalizeSliceId(sliceId);
  const cur = navState?.wizardBySlice?.[normalized];
  if (!cur) return { ok: false };
  if (navState.consumerLockMode === 'locked_consumer') {
    return { ok: false, error: '当前处于只读锁定模式，禁止放弃修改。' };
  }

  const base = baselineMap?.[normalized] || null;
  if (base) {
    navState.wizardBySlice[normalized] = createDefaultSliceState({
      ...base,
      sliceId: normalized,
      draftDirty: false,
      updatedAt: new Date().toISOString(),
    });
  } else {
    navState.wizardBySlice[normalized] = createDefaultSliceState({
      sliceId: normalized,
      displayName: cur.displayName,
      orderIndex: cur.orderIndex,
      artifactKind: cur.artifactKind,
      dependsOnSliceIds: cur.dependsOnSliceIds,
      contractVersion: cur.contractVersion,
      requiredUpstreamContracts: cur.requiredUpstreamContracts,
      verifiedReleaseId: cur.verifiedReleaseId,
      focusStep: 'chat',
      draftDirty: false,
    });
  }
  return { ok: true, slice: navState.wizardBySlice[normalized] };
}

/**
 * 序列化 ui-state.json 载荷前强制剥离每个切片的 sampleText 与所有瞬态/敏感凭据字段。
 */
export function serializeUiStateForPersistence(navState) {
  const cloneSlice = s => {
    const copy = {};
    for (const [k, v] of Object.entries(s || {})) {
      if (TRANSIENT_OR_SECRET_SLICE_FIELDS.includes(k)) continue;
      copy[k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
    }
    return copy;
  };

  const wizardBySlice = {};
  for (const [id, slice] of Object.entries(navState?.wizardBySlice || {})) {
    const cleanId = normalizeSliceId(id);
    wizardBySlice[cleanId] = cloneSlice(slice);
  }

  const out = {
    schemaVersion: 2,
    rootDigest: /^[a-f0-9]{16,64}$/.test(String(navState?.rootDigest || ''))
      ? navState.rootDigest
      : '0000000000000000',
    savedAt: new Date().toISOString(),
    triView: TRI_VIEWS.includes(navState?.triView) ? navState.triView : 'wizard',
    developerDetailsExpanded: Boolean(navState?.developerDetailsExpanded),
    consumerLockMode: navState?.consumerLockMode === 'locked_consumer' ? 'locked_consumer' : 'editable',
    securityTier: navState?.securityTier === 'intranet' ? 'intranet' : (navState?.securityTier === 'unconfigured' ? 'unconfigured' : 'public'),
    activeScreen: navState?.activeScreen || 'launcher',
    activeScenario: navState?.activeScenario || 'launcher',
    sidebarCollapsed: Boolean(navState?.sidebarCollapsed),
    rightCanvasOpen: navState?.rightCanvasOpen !== false,
    rightTab: navState?.rightTab || 'report',
    entryRole: navState?.entryRole === 'colleague' ? 'colleague' : 'author',
    densityMode: DENSITY_MODES.includes(navState?.densityMode) ? navState.densityMode : 'guided',
    densityLockedByUser: navState?.densityLockedByUser || null,
    densityAutoReason: navState?.densityAutoReason || null,
    previewRole: navState?.previewRole === 'colleague' ? 'colleague' : 'author',
    onboarding: normalizeOnboardingState(navState?.onboarding),
    returnedSampleTodo: navState?.returnedSampleTodo ? { ...navState.returnedSampleTodo } : null,
    dailyBatchDisposition: navState?.dailyBatchDisposition ? { ...navState.dailyBatchDisposition } : null,
    handoffReceipt: navState?.handoffReceipt ? { ...navState.handoffReceipt } : null,
    workbenchCursor: navState?.workbenchCursor ? { ...navState.workbenchCursor } : null,
    taskBoardCursor: navState?.taskBoardCursor ? { ...navState.taskBoardCursor } : null,
    pipelineNodeToggles: { ...(navState?.pipelineNodeToggles || {}) },
    activeWizardSliceId: navState?.activeWizardSliceId ? normalizeSliceId(navState.activeWizardSliceId) : null,
    overviewCursor: {
      inspectedSliceId: navState?.overviewCursor?.inspectedSliceId
        ? normalizeSliceId(navState.overviewCursor.inspectedSliceId)
        : null,
      highlightedEdge: navState?.overviewCursor?.highlightedEdge || null,
      devDetailsActiveTab: normalizeLegacyDevTab(navState?.overviewCursor?.devDetailsActiveTab || 'workbench'),
    },
    dailyRunCursor: {
      activeRunSliceId: navState?.dailyRunCursor?.activeRunSliceId
        ? normalizeSliceId(navState.dailyRunCursor.activeRunSliceId)
        : null,
      activeBatchJobId: navState?.dailyRunCursor?.activeBatchJobId || null,
      pinnedBatchReleaseId: navState?.dailyRunCursor?.pinnedBatchReleaseId || null,
      batchProgress: {
        completed: Number(navState?.dailyRunCursor?.batchProgress?.completed || 0),
        total: Number(navState?.dailyRunCursor?.batchProgress?.total || 0),
        status: navState?.dailyRunCursor?.batchProgress?.status || 'idle',
      },
      selectedBundleId: navState?.dailyRunCursor?.selectedBundleId || null,
      selectedFindingId: navState?.dailyRunCursor?.selectedFindingId || null,
    },
    wizardBySlice,
  };

  for (const k of TRANSIENT_OR_SECRET_ROOT_FIELDS) {
    delete out[k];
  }
  if (out.consumerLockMode === 'locked_consumer') {
    delete out.securityTier;
  }
  return out;
}

/**
 * 400ms 防抖异步持久化控制器（支持关键节点 flushSave 立即落盘）。
 */
export function createDebouncedUiStateSaver(saveFn, delayMs = 400) {
  let timer = null;
  let pendingState = null;
  let saveChain = Promise.resolve();

  const enqueueSerializedSave = targetState => {
    if (!targetState || typeof saveFn !== 'function') return Promise.resolve(null);
    const run = saveChain
      .catch(() => null)
      .then(() => saveFn(serializeUiStateForPersistence(targetState)));
    saveChain = run.catch(() => null);
    return run;
  };

  const flushSave = async (stateOverride = null) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const target = stateOverride || pendingState;
    pendingState = null;
    return enqueueSerializedSave(target);
  };

  const scheduleSave = navState => {
    pendingState = navState;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const snapshot = pendingState;
      pendingState = null;
      if (snapshot && typeof saveFn === 'function') {
        void enqueueSerializedSave(snapshot).catch(() => {});
      }
    }, delayMs);
  };

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingState = null;
  };

  return { scheduleSave, flushSave, cancel };
}

/**
 * 正向影响传递闭包（BFS）：计算源切片口径实质变化后全部直接与间接下游模块。
 */
export function computeForwardImpactClosure(slicesById, changedSliceIds) {
  const reverseAdj = new Map();
  for (const [sliceId, slice] of Object.entries(slicesById || {})) {
    for (const upstreamId of slice?.dependsOnSliceIds || []) {
      if (!reverseAdj.has(upstreamId)) reverseAdj.set(upstreamId, new Set());
      reverseAdj.get(upstreamId).add(sliceId);
    }
  }

  const seeds = new Set(Array.isArray(changedSliceIds) ? changedSliceIds : [changedSliceIds]);
  const visited = new Set(seeds);
  const queue = [...seeds].map(id => ({ sliceId: id, depth: 0 }));
  const impacted = [];

  while (queue.length > 0) {
    const { sliceId, depth } = queue.shift();
    for (const downstreamId of reverseAdj.get(sliceId) || []) {
      if (visited.has(downstreamId)) continue;
      visited.add(downstreamId);
      impacted.push({ sliceId: downstreamId, depth: depth + 1, viaSliceId: sliceId });
      queue.push({ sliceId: downstreamId, depth: depth + 1 });
    }
  }
  return impacted;
}

/**
 * 逆向先决传递闭包（BFS）：计算目标切片所需的全部直接与间接上游依赖。
 */
export function computeUpstreamClosure(slicesById, targetSliceId) {
  const visited = new Set([targetSliceId]);
  const queue = [targetSliceId];
  const upstreams = [];
  while (queue.length > 0) {
    const curId = queue.shift();
    for (const depId of slicesById?.[curId]?.dependsOnSliceIds || []) {
      if (visited.has(depId)) continue;
      visited.add(depId);
      upstreams.push(depId);
      queue.push(depId);
    }
  }
  return upstreams;
}

/**
 * 单模块回退兼容与增量导出守卫。
 */
export function evaluateRollbackSafety({
  slicesById,
  currentReleaseSlices = {},
  targetSliceId,
  targetContractVersion,
  targetRequiredUpstreamContracts = {},
  incrementalRecordCount = 0,
}) {
  const allDownstreams = computeForwardImpactClosure(slicesById, [targetSliceId]);
  const incompatibleDownstreams = [];
  const impactedDownstreams = [];
  const draftDownstreams = [];

  for (const item of allDownstreams) {
    const activeSlice = currentReleaseSlices?.[item.sliceId];
    const draftSlice = slicesById?.[item.sliceId];
    const verifiedId = activeSlice?.verifiedReleaseId ?? draftSlice?.verifiedReleaseId ?? null;
    if (verifiedId) {
      impactedDownstreams.push(item);
      const reqMap = (draftSlice?.requiredUpstreamContracts && Object.keys(draftSlice.requiredUpstreamContracts).length > 0)
        ? draftSlice.requiredUpstreamContracts
        : (activeSlice?.requiredUpstreamContracts ?? draftSlice?.requiredUpstreamContracts);
      const requiredVer = reqMap?.[targetSliceId];
      if (typeof requiredVer === 'number' && targetContractVersion < requiredVer) {
        incompatibleDownstreams.push({
          ...item,
          requiredContractVersion: requiredVer,
          targetContractVersion,
        });
      } else if (requiredVer && typeof requiredVer === 'object') {
        const minVerNum = typeof requiredVer.minContractVersion === 'number'
          ? requiredVer.minContractVersion
          : (requiredVer.compatibleWithV10 === false ? 2 : 1);
        if (targetContractVersion < minVerNum) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: minVerNum,
            requiredFields: requiredVer.requiredFields || [],
            targetContractVersion,
          });
        }
      } else if (requiredVer === undefined && item.depth === 1) {
        const activeUpstreamVer = currentReleaseSlices?.[targetSliceId]?.contractVersion
          ?? slicesById?.[targetSliceId]?.contractVersion
          ?? 1;
        if (targetContractVersion < activeUpstreamVer) {
          incompatibleDownstreams.push({
            ...item,
            requiredContractVersion: activeUpstreamVer,
            targetContractVersion,
          });
        }
      }
    } else if (draftSlice?.draftDirty) {
      draftDownstreams.push(item);
    }
  }

  const incompatibleUpstreams = [];
  for (const [depId, minContractVersion] of Object.entries(targetRequiredUpstreamContracts || {})) {
    const activeUp = currentReleaseSlices?.[depId] ?? slicesById?.[depId];
    const currentUpVer = activeUp?.contractVersion ?? 0;
    const minNum = typeof minContractVersion === 'number' ? minContractVersion : 1;
    if (!activeUp?.verifiedReleaseId || currentUpVer < minNum) {
      incompatibleUpstreams.push({
        sliceId: depId,
        requiredContractVersion: minNum,
        currentContractVersion: activeUp?.verifiedReleaseId ? currentUpVer : null,
      });
    }
  }

  const requiresIncrementalExport = incrementalRecordCount > 0;
  return {
    canRollbackDirectly:
      incompatibleDownstreams.length === 0
      && incompatibleUpstreams.length === 0
      && !requiresIncrementalExport,
    blockedByDownstream: incompatibleDownstreams.length > 0,
    incompatibleDownstreams,
    impactedDownstreams,
    draftDownstreams,
    incompatibleUpstreams,
    requiresIncrementalExport,
    incrementalRecordCount,
  };
}

/**
 * 四维完备度硬锁与不可移除底线环节校验（缺失维度时必按实际命名列出）。
 */
export function validatePipelineAssembly(nodes = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  const enabledNodes = list.filter(n => n && n.enabled !== false);
  const disabledNonRemovable = list.filter(
    n => n && (n.removable === false || NON_REMOVABLE_PIPELINE_NODES.includes(n.id)) && n.enabled === false,
  );

  const coveredDimensions = new Set();
  for (const n of enabledNodes) {
    if (typeof n.dim === 'string' && n.dim) coveredDimensions.add(n.dim);
    if (Array.isArray(n.dimensions)) {
      for (const d of n.dimensions) coveredDimensions.add(d);
    }
  }

  const missingDimensions = ALL_COMPLETENESS_DIMENSIONS.filter(d => !coveredDimensions.has(d));
  const missingDimensionLabels = missingDimensions.map(d => COMPLETENESS_DIMENSION_LABELS[d] || d);

  const valid = disabledNonRemovable.length === 0 && missingDimensions.length === 0;
  let message = '';
  if (!valid) {
    const parts = [];
    if (disabledNonRemovable.length > 0) {
      parts.push(`不可关闭底线环节「${disabledNonRemovable.map(n => n.name || n.id).join('、')}」`);
    }
    if (missingDimensionLabels.length > 0) {
      parts.push(`缺少完整度维度：${missingDimensionLabels.join('、')}`);
    }
    message = `四维硬锁拦截：${parts.join('；')}，禁止保存。`;
  }

  return {
    valid,
    coveredDimensions: [...coveredDimensions],
    missingDimensions,
    missingDimensionLabels,
    disabledNonRemovable,
    message,
  };
}

/**
 * 动态分母计算人工定标盲测进度与版本防退步统计。
 */
export function getBlindEvalStats(blindEvalItems = [], baselineScore = null) {
  const items = Array.isArray(blindEvalItems) ? blindEvalItems : [];
  const total = items.length;
  const judgedCount = items.filter(i => i.humanExpectedVerdict === 'allow' || i.humanExpectedVerdict === 'block').length;
  const unjudgedCount = Math.max(0, total - judgedCount);
  const matchedCount = items.filter(
    i => (i.humanExpectedVerdict === 'allow' || i.humanExpectedVerdict === 'block')
      && i.lastActualVerdict === i.humanExpectedVerdict,
  ).length;
  const baselinePassed = baselineScore && Number.isFinite(baselineScore.passed)
    ? baselineScore.passed
    : items.filter(i => i.baselinePassed).length;
  const baselineTotal = baselineScore && Number.isFinite(baselineScore.total) && baselineScore.total > 0
    ? baselineScore.total
    : total;

  return {
    total,
    judgedCount,
    unjudgedCount,
    matchedCount,
    allJudged: total > 0 && unjudgedCount === 0,
    baselinePassed,
    baselineTotal,
  };
}

/**
 * 判定切片是否允许正式启用（存在下游未复测项或锁定消费态均阻断）。
 */
export function canPromoteSliceRelease(navState) {
  if (navState?.consumerLockMode === 'locked_consumer') {
    return { allowed: false, reason: '部门只读锁定包禁止重新启用新版规则。' };
  }
  const pendingReverify = Object.values(navState?.wizardBySlice || {}).filter(s => s?.needsReverify);
  if (pendingReverify.length > 0) {
    return {
      allowed: false,
      reason: `存在 ${pendingReverify.length} 个关联模块待重新核对（${pendingReverify.map(s => s.displayName).join('、')}），请先完成复测后再启用。`,
      pendingSlices: pendingReverify.map(s => s.sliceId),
    };
  }
  return { allowed: true, reason: null, pendingSlices: [] };
}

/**
 * 安全调用 Studio v1.0.0 后端 API；仅在路由未挂载(404/405/501)或离线不可达时回退本地处理，
 * 遇到真实业务校验/越权拦截(400/403/409)时严格透传失败。
 */
export async function callV1ApiWithFallback(fetchFn, url, options = {}, fallbackFn = null) {
  try {
    const res = await fetchFn(url, options);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if ((res.status === 404 || res.status === 405 || res.status === 501) && typeof fallbackFn === 'function') {
      return { fromFallback: true, data: await fallbackFn() };
    }
    if (!res.ok || data?.ok === false) {
      const err = new Error(data?.error || data?.message || `请求失败 (${res.status})`);
      err.statusCode = res.status;
      err.code = data?.code || data?.errorCode || null;
      err.payload = data;
      throw err;
    }
    return { fromFallback: false, data };
  } catch (err) {
    if (err && typeof err.statusCode === 'number') throw err;
    if (typeof fallbackFn === 'function') {
      return { fromFallback: true, data: await fallbackFn(err) };
    }
    throw err;
  }
}

/**
 * 供原型或无后端演示模式快速初始化 4/6 切片多路径场景。
 */
export function createDemoMultiSlicePreset(count = 6) {
  const templates = [
    {
      sliceId: 'slice-1-expense',
      orderIndex: 1,
      displayName: '① 差旅报销审单助手',
      artifactKind: 'skill_assistant',
      dependsOnSliceIds: [],
      verifiedReleaseId: 'v1.0',
      focusStep: 'chat',
      runStatus: 'idle',
      draftDirty: false,
    },
    {
      sliceId: 'slice-2-travel',
      orderIndex: 2,
      displayName: '② 外币差旅津贴计算器',
      artifactKind: 'skill_assistant',
      dependsOnSliceIds: ['slice-1-expense'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'decision',
      runStatus: 'paused',
      draftDirty: true,
      pauseSupplementDraft: '补充说明：港澳地区按境内一线城市 1.2 倍计算。',
      lastCheckpointCard: {
        stageId: 'reverse_and_contract',
        capturedAt: '2026-12-01T00:00:00.000Z',
        summary: '已保留检查点：识别出港澳地区币种与境内标准衔接疑问。',
      },
    },
    {
      sliceId: 'slice-3-booking',
      orderIndex: 3,
      displayName: '③ 会议室与设备借还小网页',
      artifactKind: 'hybrid_skill_webapp',
      dependsOnSliceIds: ['slice-1-expense'],
      verifiedReleaseId: 'v1.1',
      contractVersion: 2,
      focusStep: 'verify',
      runStatus: 'idle',
    },
    {
      sliceId: 'slice-4-process',
      orderIndex: 4,
      displayName: '④ 采购应急付款流程包',
      artifactKind: 'process_governance',
      dependsOnSliceIds: ['slice-2-travel', 'slice-3-booking'],
      requiredUpstreamContracts: { 'slice-3-booking': 2 },
      verifiedReleaseId: 'v1.0',
      focusStep: 'activate',
      runStatus: 'idle',
    },
    {
      sliceId: 'slice-5-vendor',
      orderIndex: 5,
      displayName: '⑤ 供应商对账单核对助手',
      artifactKind: 'skill_assistant',
      dependsOnSliceIds: ['slice-4-process'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'chat',
      runStatus: 'idle',
    },
    {
      sliceId: 'slice-6-archive',
      orderIndex: 6,
      displayName: '⑥ 月度归档台账导出包',
      artifactKind: 'internal_webapp',
      dependsOnSliceIds: ['slice-5-vendor'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'activate',
      runStatus: 'idle',
    },
  ];
  return templates.slice(0, count).map(t => createDefaultSliceState(t));
}

const UI_DECORATIVE_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u26FF\u2700-\u27BF\uFE0Fⓘ✎]/gu;
const STATUS_PREFIX_EMOJI_RE = /^\s*(?:[\u{1F7E0}-\u{1F7EB}\u26AA\u26AB\u2705\u2713\u2714\u2715\u2716\u2717\u2718\u274C\u23F3\u23F8\u26A0]\uFE0F?|\u{1F517}\uFE0F?|\u{1F6E1}\uFE0F?|\u{1F4DD}\uFE0F?|\u{1F512}\uFE0F?|\u{1F513}\uFE0F?)\s*/u;

export const TONE_TO_STATUS_DOT = Object.freeze({
  emerald: 'is-ok',
  ok: 'is-ok',
  amber: 'is-warn',
  warn: 'is-warn',
  rose: 'is-err',
  err: 'is-err',
  danger: 'is-err',
  indigo: 'is-info',
  blue: 'is-info',
  purple: 'is-info',
  info: 'is-info',
  zinc: 'is-muted',
  muted: 'is-muted',
});

/**
 * 清理界面展示文本中的彩色装饰性 Emoji 与 ⓘ 标记（保留普通标点与字母数字）。
 * @param {string} text
 * @returns {string}
 */
export function stripUiEmoji(text) {
  return String(text ?? '')
    .replace(UI_DECORATIVE_EMOJI_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 创建统一 8px 语义圆点节点（.st-status-dot.is-*）。
 */
export function createStatusDotNode(doc, tone = 'zinc') {
  const dot = doc.createElement('span');
  const cls = TONE_TO_STATUS_DOT[String(tone || 'zinc')] || 'is-muted';
  dot.className = `st-status-dot ${cls}`;
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/**
 * 创建干净胶囊标签；当原文本带状态图标前缀或显式指定 withDot 时，渲染语义圆点 + 纯净中文标签。
 */
export function createStatusBadgeNode(doc, text, tone = 'zinc', { withDot = null } = {}) {
  const raw = String(text ?? '');
  const hadStatusPrefix = STATUS_PREFIX_EMOJI_RE.test(raw);
  const cleanLabel = stripUiEmoji(raw);
  const span = doc.createElement('span');
  span.className = `st-badge st-badge-${tone || 'zinc'}`;
  const showDot = withDot === true || (withDot !== false && hadStatusPrefix);
  if (showDot && cleanLabel) {
    const lbl = doc.createElement('span');
    lbl.textContent = cleanLabel;
    span.append(createStatusDotNode(doc, tone), lbl);
  } else {
    span.textContent = cleanLabel;
  }
  return span;
}

/**
 * 创建统一编号标签节点：<code data-kind="id">...</code>。
 */
export function createIdCodeNode(doc, idText, extraClass = '') {
  const node = doc.createElement('code');
  node.setAttribute('data-kind', 'id');
  if (extraClass) node.className = extraClass;
  node.textContent = String(idText ?? '');
  return node;
}

/**
 * 格式化 E2E 测试场景为全局无歧义编号（如 TC-J-001、TC-R-001、TC-W-001、TC-Z-001）。
 */
export function formatTestCaseDisplayId(spec, rawCaseId) {
  const raw = String(rawCaseId || 'TC').trim();
  const hay = `${spec?.specId || ''} ${spec?.path || ''} ${spec?.title || ''}`;
  let suiteCode = '';
  if (/USER[-_]?JOURNEY|用户旅程|核心用户旅程/i.test(hay)) suiteCode = 'J';
  else if (/SMOKE[-_]?AND[-_]?REGRESSION|V1[-_]?SMOKE|冒烟与回归|回归/i.test(hay)) suiteCode = 'R';
  else if (/WORKBENCH|工作台/i.test(hay)) suiteCode = 'W';
  else if (/ZERO[-_]?THRESHOLD|零门槛/i.test(hay)) suiteCode = 'Z';
  else if (/CLIENT|桌面/i.test(hay)) suiteCode = 'C';
  if (!suiteCode) return raw;
  const m = /^TC-(\d+[a-z]?)$/i.exec(raw);
  if (m) return `TC-${suiteCode}-${m[1]}`;
  return `${suiteCode}-${raw}`;
}

/**
 * 为 SSE 地址安全追加或更新 lastEventId 查询参数（兼容相对路径与绝对 URL）。
 */
export function appendLastEventIdParam(rawUrl, lastEventId) {
  const baseStr = String(rawUrl || '').trim();
  if (!baseStr) return '';
  const cleanId = lastEventId === null || lastEventId === undefined ? '' : String(lastEventId).trim();
  if (!cleanId) return baseStr;
  const isAbs = /^[a-z][a-z0-9+.-]*:\/\//i.test(baseStr);
  try {
    const parsed = new URL(baseStr, isAbs ? undefined : 'http://127.0.0.1');
    parsed.searchParams.set('lastEventId', cleanId);
    return isAbs ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    const sep = baseStr.includes('?') ? '&' : '?';
    return `${baseStr}${sep}lastEventId=${encodeURIComponent(cleanId)}`;
  }
}

/**
 * 创建具备 Last-Event-ID 断线指数退避重连与幂等去重能力的 SSE 客户端句柄。
 * 返回句柄兼容标准 EventSource.close()，便于无缝替换现有订阅点。
 */
export function createResilientEventSource(streamUrl, options = {}) {
  const EventSourceCtor = options.EventSourceCtor ?? (typeof EventSource !== 'undefined' ? EventSource : null);
  if (typeof EventSourceCtor !== 'function') {
    throw new Error('当前运行环境缺少 EventSource 实现。');
  }
  const events = options.events && typeof options.events === 'object' ? options.events : {};
  const terminalSet = new Set(Array.isArray(options.terminalEvents) ? options.terminalEvents : ['turn_complete', 'done']);
  const backoffMs = Array.isArray(options.backoffMs) && options.backoffMs.length > 0
    ? options.backoffMs.map(v => Math.max(0, Number(v) || 0))
    : [250, 750, 1500];
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0
    ? options.maxRetries
    : backoffMs.length;
  const maxTotalRetries = Number.isInteger(options.maxTotalRetries) && options.maxTotalRetries >= maxRetries
    ? options.maxTotalRetries
    : Math.max(maxRetries * 3, maxRetries);
  const setTimeoutFn = options.setTimeoutFn || setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn || clearTimeout;

  let currentEs = null;
  let retryTimer = null;
  let closed = false;
  let completed = false;
  let lastEventId = options.initialLastEventId ? String(options.initialLastEventId).trim() : '';
  let lastNativeEventId = '';
  let reconnectCount = 0;
  let consecutiveFailures = 0;
  const seenEventIds = new Set();

  const parseSeqFromData = ev => {
    try {
      const parsed = JSON.parse(ev?.data || '{}');
      if (parsed && (typeof parsed.seq === 'number' || typeof parsed.seq === 'string')) {
        const s = String(parsed.seq).trim();
        if (s) return s;
      }
    } catch {}
    return '';
  };

  const extractEventId = ev => {
    const seqId = parseSeqFromData(ev);
    const nativeId = ev?.lastEventId === null || ev?.lastEventId === undefined ? '' : String(ev.lastEventId).trim();
    if (seqId) {
      if (nativeId) lastNativeEventId = nativeId;
      return { id: seqId, inherited: false };
    }
    if (!nativeId) return { id: '', inherited: false };
    if (nativeId === lastNativeEventId) {
      // Per W3C EventSource spec, an event without an explicit `id:` line inherits the
      // previous event's lastEventId. Treat an unchanged native lastEventId without data.seq
      // as inherited so we never silently drop legitimate id-less events.
      return { id: '', inherited: true };
    }
    lastNativeEventId = nativeId;
    return { id: nativeId, inherited: false };
  };

  const advanceCheckpointId = nextId => {
    if (!nextId) return;
    const nextNum = /^\d+$/.test(nextId) ? Number(nextId) : null;
    const curNum = /^\d+$/.test(lastEventId) ? Number(lastEventId) : null;
    if (nextNum !== null && curNum !== null) {
      if (nextNum > curNum) lastEventId = nextId;
      return;
    }
    lastEventId = nextId;
  };

  const clearPendingTimer = () => {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const closeCurrentEs = () => {
    if (currentEs) {
      const target = currentEs;
      currentEs = null;
      try { target.onerror = null; } catch {}
      try { target.onopen = null; } catch {}
      try { target.close(); } catch {}
    }
  };

  const openConnection = isRetry => {
    if (closed || completed) return;
    const targetUrl = isRetry && lastEventId ? appendLastEventIdParam(streamUrl, lastEventId) : String(streamUrl);
    const es = new EventSourceCtor(targetUrl);
    currentEs = es;
    let notifiedReconnected = false;

    es.onopen = () => {
      if (closed || completed || currentEs !== es) return;
      // Do NOT reset consecutiveFailures here: if the server returns 200 and closes
      // immediately without delivering a new event, consecutiveFailures must advance so
      // maxRetries / onExhausted terminates cleanly instead of looping forever.
      if (isRetry && !notifiedReconnected) {
        notifiedReconnected = true;
        options.onReconnected?.({ attempt: reconnectCount, lastEventId: lastEventId || null, url: targetUrl });
      }
    };

    for (const [eventName, handler] of Object.entries(events)) {
      if (typeof handler !== 'function') continue;
      es.addEventListener(eventName, ev => {
        if (closed || completed || currentEs !== es) return;
        const { id: evId } = extractEventId(ev);
        if (evId) {
          if (seenEventIds.has(evId)) return;
          seenEventIds.add(evId);
          advanceCheckpointId(evId);
        }
        consecutiveFailures = 0;
        const isTerminal = terminalSet.has(eventName);
        if (isTerminal) {
          completed = true;
          clearPendingTimer();
          closeCurrentEs();
        }
        handler(ev, { eventId: evId || null, reconnectCount });
      });
    }

    es.onerror = err => {
      if (closed || completed || currentEs !== es) return;
      closeCurrentEs();
      if (consecutiveFailures < maxRetries && reconnectCount < maxTotalRetries) {
        consecutiveFailures += 1;
        reconnectCount += 1;
        const delayMs = backoffMs[Math.min(consecutiveFailures - 1, backoffMs.length - 1)];
        const nextUrl = lastEventId ? appendLastEventIdParam(streamUrl, lastEventId) : String(streamUrl);
        options.onReconnecting?.({
          attempt: consecutiveFailures,
          totalReconnects: reconnectCount,
          maxRetries,
          lastEventId: lastEventId || null,
          delayMs,
          url: nextUrl,
          error: err,
        });
        retryTimer = setTimeoutFn(() => {
          retryTimer = null;
          openConnection(true);
        }, delayMs);
        return;
      }
      closed = true;
      clearPendingTimer();
      options.onExhausted?.({
        attempts: consecutiveFailures,
        totalReconnects: reconnectCount,
        lastEventId: lastEventId || null,
        error: err,
      });
    };
  };

  openConnection(false);

  return {
    close() {
      closed = true;
      clearPendingTimer();
      closeCurrentEs();
    },
    getLastEventId() {
      return lastEventId || null;
    },
    getReconnectCount() {
      return reconnectCount;
    },
    getState() {
      if (completed) return 'completed';
      if (closed) return 'closed';
      if (retryTimer !== null) return 'reconnecting';
      return 'open';
    },
    get current() {
      return currentEs;
    },
  };
}

/**
 * 跨标签页并发写入同步协调器：优先使用 BroadcastChannel，并挂载 storage 事件兜底与消息去重。
 */
export function createStudioTabSync(options = {}) {
  const channelName = String(options.channelName || 'skill-family-studio-sync-v1');
  const storageKey = String(options.storageKey || 'studio:tab-sync:v1');
  const win = options.win ?? (typeof window !== 'undefined' ? window : null);
  const BroadcastChannelCtor = options.BroadcastChannelCtor
    ?? (typeof BroadcastChannel !== 'undefined' ? BroadcastChannel : win?.BroadcastChannel ?? null);
  const onRemoteMessage = typeof options.onRemoteMessage === 'function' ? options.onRemoteMessage : () => {};
  const clientId = String(options.clientId || `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  let channel = null;
  let closed = false;
  let seq = 0;
  const seenMsgIds = new Set();

  const rememberMsgId = id => {
    if (!id) return false;
    if (seenMsgIds.has(id)) return false;
    seenMsgIds.add(id);
    if (seenMsgIds.size > 200) {
      const oldest = seenMsgIds.values().next().value;
      if (oldest) seenMsgIds.delete(oldest);
    }
    return true;
  };

  const handleIncoming = raw => {
    if (closed || !raw || typeof raw !== 'object') return;
    if (raw.clientId === clientId) return;
    if (raw.msgId && !rememberMsgId(String(raw.msgId))) return;
    try {
      Promise.resolve(onRemoteMessage(raw)).catch(() => {});
    } catch {}
  };

  if (typeof BroadcastChannelCtor === 'function') {
    try {
      channel = new BroadcastChannelCtor(channelName);
      channel.onmessage = ev => {
        handleIncoming(ev?.data);
      };
    } catch {
      channel = null;
    }
  }

  const onStorage = ev => {
    if (closed || !ev || ev.key !== storageKey || !ev.newValue) return;
    try {
      const parsed = JSON.parse(ev.newValue);
      handleIncoming(parsed);
    } catch {}
  };
  if (win && typeof win.addEventListener === 'function') {
    try {
      win.addEventListener('storage', onStorage);
    } catch {}
  }

  return {
    clientId,
    broadcast(payload = {}) {
      if (closed) return null;
      seq += 1;
      const envelope = {
        msgId: `${clientId}-${seq}-${Date.now()}`,
        clientId,
        ts: Date.now(),
        ...payload,
      };
      rememberMsgId(envelope.msgId);
      if (channel) {
        try { channel.postMessage(envelope); } catch {}
      }
      try {
        const storage = win?.localStorage;
        if (storage && typeof storage.setItem === 'function') {
          storage.setItem(storageKey, JSON.stringify(envelope));
        }
      } catch {}
      return envelope;
    },
    close() {
      closed = true;
      if (channel) {
        try { channel.close(); } catch {}
        channel = null;
      }
      if (win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('storage', onStorage); } catch {}
      }
    },
  };
}


