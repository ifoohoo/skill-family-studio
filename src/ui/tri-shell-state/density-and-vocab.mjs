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
// 视图常量、密度决策、大白话保护（VocabularyGuard）、窗口水位与资产双轨演进。

import { t } from '../../i18n.mjs';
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
      displayPercentText: t('common.text_ui_3759'),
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
      displayPercentText: t('common.text_ui_3759'),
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
  [/\b(?:ACP|JSONL)\s*(?:协议|流式|会话|轨道)?/gi, t('common.dialogue')],
  [/\bSSE\b/gi, t('common.progress_ui_5240')],
  [/\bDaemon\b/gi, t('common.background')],
  [/\bWAL\b/gi, t('common.session_draft_record')],
  [/\bSQLite\b/gi, t('common.local_record')],
  [/\bToken\s*水位/gi, t('common.dialogue_docs')],
  // 2. 加密摘要与工作区标识
  [/\bSHA-?256\b/gi, t('common.fingerprint_verify')],
  [/\bRootDigest\b/gi, t('common.project_ui_5246')],
  [/\bsliceId\b/gi, t('common.module_id')],
  [/\btaskId\b/gi, t('common.task_id')],
  // 3. 扩展包与许可证工程词
  [/\bui-?packs?\b/gi, t('common.feature_component')],
  [/\bSPDX\b/gi, t('common.protocol')],
  [/\bSBOM\b/gi, t('common.component_list')],
  [/\bGPL(?:-[0-9.]+)?\b|\bEPL(?:-[0-9.]+)?\b|\bAGPL(?:-[0-9.]+)?\b/gi, t('common.restricted_protocol')],
  [/\bskillpack\b/gi, t('common.capability_pack_file')],
  [/\beval[-_ ]?va[u]lt\/?/gi, t('common.question_bank')],
  // 4. 编排状态与错误代码
  [/\bHTTP\s*502\b|\b502\s*Bad\s*Gateway\b/gi, t('common.connect_timeout_retry')],
  [/\b422\b/g, t('common.verify_intercept')],
  [/\bMD[-]UNFINALIZED\b/g, t('common.unfinalized_draft')],
  [/\bSYNTHETIC[_]SURROGATE_V1\b/g, t('common.privacy_simulate_surrogate')],
  // 5. 内部目录路径与配置名
  [/\bapp[d]ata\/?/gi, t('common.local_data_dir')],
  [/\.feed[b]ack\.json/gi, t('common.single_feedback_file')],
  [/process\.[b]pmn/gi, t('common.flow_diagram_file')],
  [/\bnode_modules\b/gi, t('common.component_dir')],
  // 6. 旧版/禁止称谓
  [/技能[组]/g, t('common.skill_family')],
  [/\u5b50\u4f53/g, t('common.subtask')],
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
  target.draftBaselineReadyNote = t('common.online_release_curver_isolated_revise_workbench_nextdraftver_colleague_daily_curver_run_impact', { cur_ver: curVer, next_draft_ver: nextDraftVer, cur_ver_2: curVer });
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
