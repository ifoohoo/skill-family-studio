// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import {
  basename,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard/redaction.mjs';
import { normalizePosixSlashes, normalizeSliceId } from './core.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

export const CLARIFY_DIMENSIONS_META = Object.freeze([
  Object.freeze({ id: 'C1', legacyId: 'D1', title: '工具定位与范围（做什么）', legacyTitle: '是什么 / 做什么', description: '做什么、输入什么与产出什么' }),
  Object.freeze({ id: 'C2', legacyId: 'D2', title: '参考资料与依据', legacyTitle: '依据来源', description: '制度文件、业务样例或人工拍板出处' }),
  Object.freeze({ id: 'C3', legacyId: 'D3', title: '完成标准与收益', legacyTitle: '价值效用', description: '受益对象、省工范围与业务价值' }),
  Object.freeze({ id: 'C4', legacyId: 'D4', title: '操作步骤与红线', legacyTitle: '做法与错例验收', description: '关键处理步骤、例外处置与错例拦截验收' }),
]);

export const CLARIFY_DIMENSIONS_META_ENGINEERING = Object.freeze([
  Object.freeze({ id: 'C1', legacyId: 'D1', title: '项目目标与核心场景', legacyTitle: '是什么 / 做什么', description: '要解决的工程问题、核心入口与输入输出' }),
  Object.freeze({ id: 'C2', legacyId: 'D2', title: '架构约束与数据事实', legacyTitle: '依据来源', description: '既有代码边界、接口契约与技术约束依据' }),
  Object.freeze({ id: 'C3', legacyId: 'D3', title: '交付范围与非目标', legacyTitle: '价值效用', description: '本轮功能范围、受益角色与明确不做边界' }),
  Object.freeze({ id: 'C4', legacyId: 'D4', title: '验收标准与质量门禁', legacyTitle: '做法与错例验收', description: '端到端验收条件、异常边界与自动化校验' }),
]);

const CLARIFY_DIM_META_I18N_KEYS = Object.freeze({
  c1_title: 'server.a2.clarify_dim_c1_title', c1_legacy_title: 'server.a2.clarify_dim_c1_legacy_title', c1_description: 'server.a2.clarify_dim_c1_description',
  c2_title: 'server.a2.clarify_dim_c2_title', c2_legacy_title: 'server.a2.clarify_dim_c2_legacy_title', c2_description: 'server.a2.clarify_dim_c2_description',
  c3_title: 'server.a2.clarify_dim_c3_title', c3_legacy_title: 'server.a2.clarify_dim_c3_legacy_title', c3_description: 'server.a2.clarify_dim_c3_description',
  c4_title: 'server.a2.clarify_dim_c4_title', c4_legacy_title: 'server.a2.clarify_dim_c4_legacy_title', c4_description: 'server.a2.clarify_dim_c4_description',
});
function clarifyDimMetaKeys(canonicalId) {
  const prefix = String(canonicalId || '').toLowerCase();
  return {
    title: CLARIFY_DIM_META_I18N_KEYS[`${prefix}_title`],
    legacyTitle: CLARIFY_DIM_META_I18N_KEYS[`${prefix}_legacy_title`],
    description: CLARIFY_DIM_META_I18N_KEYS[`${prefix}_description`],
  };
}

const CLARIFY_I18N_KEYS = Object.freeze({
  rework_incomplete: 'server.a2.clarify_rework_incomplete',
  rework_upstream_c1: 'server.a2.clarify_rework_upstream_c1',
  rework_upstream_c4: 'server.a2.clarify_rework_upstream_c4',
  sub_rework_parent: 'server.a2.clarify_sub_rework_parent',
  sub_rework_incomplete: 'server.a2.clarify_sub_rework_incomplete',
});

export function getClarifyDimensionsMetaForProfile(profileContext = null, locale = null) {
  const meta = (profileContext && profileContext.hasSkillFamilyPack === false)
    ? CLARIFY_DIMENSIONS_META_ENGINEERING
    : CLARIFY_DIMENSIONS_META;
  return projectA2Value(meta, locale);
}

const CLARIFY_DIM_TO_CANONICAL = Object.freeze({
  C1: 'C1', D1: 'C1', c1: 'C1', d1: 'C1',
  C2: 'C2', D2: 'C2', c2: 'C2', d2: 'C2',
  C3: 'C3', D3: 'C3', c3: 'C3', d3: 'C3',
  C4: 'C4', D4: 'C4', c4: 'C4', d4: 'C4',
});

const CLARIFY_CANONICAL_TO_LEGACY = Object.freeze({
  C1: 'D1',
  C2: 'D2',
  C3: 'D3',
  C4: 'D4',
});

export function normalizeClarifyDimId(rawId, fallback = null) {
  const s = String(rawId ?? '').trim();
  return CLARIFY_DIM_TO_CANONICAL[s] || fallback;
}

const SCAFFOLD_ONLY_BASENAMES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'tsconfig.json',
  'jsconfig.json',
  '.gitignore',
  '.npmrc',
  '.projenrc.js',
  'eslint.config.js',
  'eslint.config.mjs',
  'vitest.config.js',
  'vitest.config.mjs',
]);

const CLARIFY_FILLER_PHRASES = new Set([
  '无',
  '暂无',
  '待定',
  '待补',
  '待补充',
  'tbd',
  'todo',
  '好的',
  '好',
  '同上',
  '略',
  '收到',
  '确认',
  '无异议',
  '没问题',
  '随便',
  'ok',
  'yes',
  'none',
  'na',
  'null',
]);

const CLARIFY_STOP_WORDS_RE = /(?:是什么|做什么|怎么做|我要|我想|做一个|用来|工具|实现|通过|完成|确保|保持|进行|处理|的|了|和|与|及|在|按|把)/g;

export const STATE_SYMBOLS = Object.freeze({
  completed: '✓',
  proposed: '◐',
  rework: '◉',
  pending: '○',
  inactive: '–',
});

function countEffectiveClarifyChars(text) {
  let s = String(text ?? '');
  s = s.replace(/\[(?:已脱敏凭据|REDACTED_KEY|已脱敏数值|已涂黑|敏感字段已脱敏|已脱敏字段)\]/g, '');
  s = s.replace(/[\s\p{P}\p{S}]+/gu, '');
  return s.length;
}

function isFillerStatement(text) {
  const clean = String(text ?? '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
  if (!clean) return true;
  if (CLARIFY_FILLER_PHRASES.has(clean)) return true;
  return false;
}

function normalizeSemanticTautologyText(text) {
  let s = String(text ?? '').toLowerCase();
  s = s.replace(/\[(?:已脱敏凭据|REDACTED_KEY|已脱敏数值|已涂黑|敏感字段已脱敏|已脱敏字段)\]/g, '');
  s = s.replace(CLARIFY_STOP_WORDS_RE, '');
  s = s.replace(/[\s\p{P}\p{S}]+/gu, '');
  return s;
}

function computeCharBigramOverlap(a, b) {
  if (!a || !b || a.length < 4 || b.length < 4) return 0;
  const toBigrams = str => {
    const set = new Set();
    for (let i = 0; i < str.length - 1; i += 1) {
      set.add(str.slice(i, i + 2));
    }
    return set;
  };
  const setA = toBigrams(a);
  const setB = toBigrams(b);
  let shared = 0;
  for (const bg of setA) {
    if (setB.has(bg)) shared += 1;
  }
  return shared / Math.min(setA.size, setB.size);
}

function isD4RestatingD1(d4Conclusion, d1Title, d1Conclusion) {
  const normD4 = normalizeSemanticTautologyText(d4Conclusion);
  const normD1Conc = normalizeSemanticTautologyText(d1Conclusion);
  const normD1Title = normalizeSemanticTautologyText(d1Title);
  if (!normD4) return false;
  if (normD1Conc.length >= 5) {
    if (normD4 === normD1Conc || normD4.includes(normD1Conc) || normD1Conc.includes(normD4)) {
      return true;
    }
    if (computeCharBigramOverlap(normD4, normD1Conc) >= 0.8) {
      return true;
    }
  }
  if (normD1Title.length >= 5) {
    if (normD4 === normD1Title || normD4.includes(normD1Title)) {
      return true;
    }
  }
  return false;
}

function isExistingRealNonSymlinkFileInRepoSync(repoRoot, rawFilePath) {
  if (!repoRoot || !rawFilePath) return { valid: false, reason: 'missing_repo_or_path', relPath: null };
  const trimmed = String(rawFilePath).trim();
  if (!trimmed || trimmed.includes('\0')) return { valid: false, reason: 'invalid_path', relPath: null };
  let repoReal;
  try {
    repoReal = realpathSync(resolve(String(repoRoot)));
  } catch {
    return { valid: false, reason: 'repo_missing', relPath: null };
  }

  let candidateAbs;
  if (isAbsolute(trimmed)) {
    candidateAbs = resolve(trimmed);
  } else {
    const cleanRel = normalizePosixSlashes(trimmed).replace(/^\.\//, '');
    if (!cleanRel || cleanRel.split('/').includes('..')) {
      return { valid: false, reason: 'path_escape', relPath: null };
    }
    candidateAbs = resolve(repoReal, cleanRel);
  }

  const normBase = repoReal === '/' ? '/' : `${repoReal}/`;
  const normTarget = normalizePosixSlashes(candidateAbs);
  const normBasePosix = normalizePosixSlashes(normBase);
  if (normTarget !== normalizePosixSlashes(repoReal) && !normTarget.startsWith(normBasePosix)) {
    return { valid: false, reason: 'path_escape', relPath: null };
  }

  const rel = normalizePosixSlashes(relative(repoReal, candidateAbs));
  const segs = rel.split('/').filter(Boolean);
  if (segs.length === 0 || segs.includes('..')) {
    return { valid: false, reason: 'path_escape', relPath: null };
  }

  let cursor = repoReal;
  for (const seg of segs) {
    cursor = join(cursor, seg);
    let st;
    try {
      st = lstatSync(cursor);
    } catch {
      return { valid: false, reason: 'file_not_found', relPath: rel };
    }
    if (st.isSymbolicLink()) {
      return { valid: false, reason: 'symlink_forbidden', relPath: rel };
    }
  }

  try {
    const leafSt = lstatSync(candidateAbs);
    if (!leafSt.isFile()) {
      return { valid: false, reason: 'not_a_file', relPath: rel };
    }
    const leafReal = realpathSync(candidateAbs);
    const leafRealPosix = normalizePosixSlashes(leafReal);
    if (leafRealPosix !== normalizePosixSlashes(repoReal) && !leafRealPosix.startsWith(normBasePosix)) {
      return { valid: false, reason: 'path_escape', relPath: rel };
    }
  } catch {
    return { valid: false, reason: 'file_not_found', relPath: rel };
  }

  const baseLower = basename(rel).toLowerCase();
  const isScaffoldOnly = SCAFFOLD_ONLY_BASENAMES.has(baseLower)
    || /^tsconfig\..+\.json$/i.test(baseLower)
    || /^\.(?:eslintrc|prettierrc).*/i.test(baseLower);

  return {
    valid: true,
    isScaffoldOnly,
    relPath: rel,
  };
}

function normalizeClarifyEvidence(rawEvidence, { repoRoot = null, extraSecrets = [] } = {}) {
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
  const items = Array.isArray(rawEvidence) ? rawEvidence : (rawEvidence !== undefined && rawEvidence !== null ? [rawEvidence] : []);
  const filePaths = [];
  const textParts = [];
  const cleanedEntries = [];

  for (const entry of items) {
    if (typeof entry === 'string') {
      const m = mask(entry).trim();
      if (m) {
        textParts.push(m);
        cleanedEntries.push(m);
      }
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const nextObj = {};
      if (typeof entry.filePath === 'string' && entry.filePath.trim()) {
        const fp = mask(entry.filePath).trim();
        filePaths.push(fp);
        nextObj.filePath = fp;
      }
      if (Array.isArray(entry.files)) {
        nextObj.files = entry.files.map(f => {
          const fp = mask(f).trim();
          if (fp) filePaths.push(fp);
          return fp;
        }).filter(Boolean);
      }
      const txt = mask(entry.summary || entry.text || entry.quote || entry.statement || entry.excerpt || '').trim();
      if (txt) {
        textParts.push(txt);
        nextObj.summary = txt;
      }
      if (Object.keys(nextObj).length > 0) cleanedEntries.push(nextObj);
    }
  }

  const fileCheckErrors = [];
  let hasValidNonScaffoldFile = false;
  let hasAnyValidFile = false;

  for (const fp of filePaths) {
    const check = isExistingRealNonSymlinkFileInRepoSync(repoRoot, fp);
    if (!check.valid) {
      fileCheckErrors.push({ filePath: fp, reason: check.reason });
    } else {
      hasAnyValidFile = true;
      if (!check.isScaffoldOnly) {
        hasValidNonScaffoldFile = true;
      }
    }
  }

  const combinedText = textParts.join(' ').trim();
  const effectiveTextChars = countEffectiveClarifyChars(combinedText);
  const textValid = Boolean(combinedText && !isFillerStatement(combinedText) && effectiveTextChars >= 12);

  let valid = false;
  let invalidReason = null;
  if (filePaths.length > 0) {
    if (fileCheckErrors.length > 0) {
      invalidReason = `evidence_file_${fileCheckErrors[0].reason}`;
    } else if (!hasValidNonScaffoldFile && !textValid) {
      invalidReason = 'scaffold_metadata_only_rejected';
    } else if (hasAnyValidFile && (hasValidNonScaffoldFile || textValid)) {
      valid = true;
    } else {
      invalidReason = 'insufficient_evidence';
    }
  } else if (textValid) {
    valid = true;
  } else {
    invalidReason = combinedText ? 'insufficient_or_filler_evidence' : 'missing_evidence';
  }

  const digest = `sha256:${createHash('sha256').update(JSON.stringify({ filePaths, combinedText })).digest('hex').slice(0, 24)}`;
  return {
    valid,
    invalidReason,
    filePaths,
    text: combinedText,
    entries: cleanedEntries,
    normalized: items.length === 1 && !Array.isArray(rawEvidence) ? (cleanedEntries[0] ?? '') : cleanedEntries,
    digest,
  };
}

function digestClarifyPayload(payload) {
  return `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}`;
}

export const CLARIFY_CANONICAL_DIM_IDS = Object.freeze(['C1', 'C2', 'C3', 'C4']);

/**
 * 纯函数校验并归一化双层四维澄清草稿（原生 C1..C4 + 向后兼容 D1..D4 + subQuestions + proposed 中间态）：
 * 1. 强校验 confirmed===true + >=8 有效字符结论 + 真实仓内非脚手架文件或 >=12 有效字符依据；
 * 2. 支持 proposed 中间态（模型提议，未经人类 confirmed 不可晋升为 completed）；
 * 3. C4/D4 反套话拦截：归一化文本严禁同义复述或包含 C1/D1 标题/结论；
 * 4. 前序摘要级联回滚：C1/D1 变更翻红 C2/C3，C1/C2/C3 任一变更或翻红均立即将曾完成 C4 及关联子问题翻为 'rework' (◉)。
 */
export function validateAndNormalizeClarifyDraft(
  rawDraft = {},
  { repoRoot = null, extraSecrets = [], preferCanonicalIds = false, locale = null } = {},
) {
  const draft = rawDraft && typeof rawDraft === 'object' && !Array.isArray(rawDraft) ? rawDraft : {};
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });

  const rawDimsInput = draft.dimensions && typeof draft.dimensions === 'object'
    ? draft.dimensions
    : draft;

  let hasCanonicalKeys = false;
  let hasLegacyDKeys = false;
  if (Array.isArray(rawDimsInput)) {
    for (const item of rawDimsInput) {
      const idStr = String(item?.id ?? '').trim().toUpperCase();
      if (/^C[1-4]$/.test(idStr)) hasCanonicalKeys = true;
      if (/^D[1-4]$/.test(idStr)) hasLegacyDKeys = true;
    }
  } else if (rawDimsInput && typeof rawDimsInput === 'object') {
    for (const k of Object.keys(rawDimsInput)) {
      const ku = k.toUpperCase();
      if (/^C[1-4]$/.test(ku)) hasCanonicalKeys = true;
      if (/^D[1-4]$/.test(ku)) hasLegacyDKeys = true;
    }
  }
  const useLegacyOutputKeys = !preferCanonicalIds && hasLegacyDKeys && !hasCanonicalKeys;
  const outputKeyFor = canonicalId => (useLegacyOutputKeys ? CLARIFY_CANONICAL_TO_LEGACY[canonicalId] : canonicalId);

  const everCanonicalSet = new Set();
  const everSubSet = new Set();
  for (const rawEver of Array.isArray(draft.everCompletedDimIds) ? draft.everCompletedDimIds : []) {
    const s = String(rawEver ?? '').trim();
    const mapped = normalizeClarifyDimId(s);
    if (mapped) everCanonicalSet.add(mapped);
    else if (s) everSubSet.add(s);
  }
  const rawReconfirm = typeof draft.reconfirmDimId === 'string' ? draft.reconfirmDimId.trim() : null;
  const reconfirmCanonicalId = rawReconfirm ? normalizeClarifyDimId(rawReconfirm) : null;

  const pickRawDim = meta => {
    if (Array.isArray(rawDimsInput)) {
      return (
        rawDimsInput.find(item => item && normalizeClarifyDimId(item.id) === meta.id)
        || {}
      );
    }
    const direct =
      rawDimsInput?.[meta.id]
      || rawDimsInput?.[meta.id.toLowerCase()]
      || rawDimsInput?.[meta.legacyId]
      || rawDimsInput?.[meta.legacyId.toLowerCase()];
    return direct && typeof direct === 'object' ? direct : {};
  };

  const preNormalized = {};
  for (const meta of CLARIFY_DIMENSIONS_META) {
    const rawDim = pickRawDim(meta);
    if (rawDim.status === 'completed' || rawDim.everCompleted === true) {
      everCanonicalSet.add(meta.id);
    }
    const defaultTitle = useLegacyOutputKeys ? meta.legacyTitle : meta.title;
    const titleMasked = mask(rawDim.title || defaultTitle).trim();
    const conclusionMasked = mask(rawDim.conclusion || rawDim.confirmedConclusion || '').trim();
    const conclusionEffectiveChars = countEffectiveClarifyChars(conclusionMasked);
    const conclusionValid = Boolean(
      conclusionMasked
      && !isFillerStatement(conclusionMasked)
      && conclusionEffectiveChars >= 8,
    );
    const evidenceInfo = normalizeClarifyEvidence(
      rawDim.evidence !== undefined ? rawDim.evidence : rawDim.evidenceOrCriteria,
      { repoRoot, extraSecrets },
    );

    preNormalized[meta.id] = {
      meta,
      raw: rawDim,
      title: titleMasked,
      confirmed: rawDim.confirmed === true,
      proposedFlag: rawDim.status === 'proposed' || rawDim.proposed === true || rawDim.source === 'model_proposal',
      conclusion: conclusionMasked,
      conclusionEffectiveChars,
      conclusionValid,
      evidenceInfo,
      reconfirm: rawDim.reconfirm === true || reconfirmCanonicalId === meta.id,
      lockedUserEdits: rawDim.lockedUserEdits && typeof rawDim.lockedUserEdits === 'object' && !Array.isArray(rawDim.lockedUserEdits)
        ? rawDim.lockedUserEdits
        : undefined,
    };
  }

  const c1 = preNormalized.C1;
  const c1Digest = digestClarifyPayload({
    title: c1.title,
    conclusion: c1.conclusion,
    evidenceDigest: c1.evidenceInfo.digest,
  });

  const canonicalDims = {};
  const normalizedDims = {};
  const validationErrors = [];

  const finalizeDim = (canonicalId, upstreamCheck = { stale: false, reason: null }) => {
    const p = preNormalized[canonicalId];
    const outId = outputKeyFor(canonicalId);
    const reasons = [];
    if (!p.confirmed) reasons.push('unconfirmed');
    if (!p.conclusionValid) reasons.push('conclusion_too_short_or_filler');
    if (!p.evidenceInfo.valid) reasons.push(p.evidenceInfo.invalidReason || 'invalid_evidence');

    const isC4Tautology = canonicalId === 'C4' && p.conclusionValid && isD4RestatingD1(p.conclusion, c1.title, c1.conclusion);
    if (isC4Tautology) {
      reasons.push('d4_tautology_restates_d1');
    }

    const structurallyValid = reasons.length === 0;
    const wasEverCompleted = everCanonicalSet.has(canonicalId);
    const proposalEvidenceAcceptable = p.evidenceInfo.valid || (p.evidenceInfo.filePaths.length === 0);
    const canBeProposed = Boolean(
      !p.confirmed
      && p.proposedFlag
      && p.conclusionValid
      && !isC4Tautology
      && proposalEvidenceAcceptable,
    );

    let status;
    let reworkReason = null;
    let reworkReasonI18nKey = null;
    let reworkReasonI18nParams = null;
    if (upstreamCheck.stale && wasEverCompleted && !p.reconfirm) {
      status = 'rework';
      reworkReason = upstreamCheck.reason;
      reworkReasonI18nKey = upstreamCheck.reasonKey || null;
      reworkReasonI18nParams = {};
    } else if (structurallyValid && (!upstreamCheck.stale || p.reconfirm)) {
      status = 'completed';
      everCanonicalSet.add(canonicalId);
    } else if (wasEverCompleted) {
      status = 'rework';
      if (upstreamCheck.stale) {
        reworkReason = upstreamCheck.reason;
        reworkReasonI18nKey = upstreamCheck.reasonKey || null;
        reworkReasonI18nParams = {};
      } else {
        reworkReason = `未满足完成条件（${reasons.join('、')}）`;
        reworkReasonI18nKey = CLARIFY_I18N_KEYS.rework_incomplete;
        reworkReasonI18nParams = { reasons: reasons.join('、') };
      }
    } else if (canBeProposed) {
      status = 'proposed';
    } else {
      status = 'pending';
    }

    if (reasons.length > 0 || upstreamCheck.stale) {
      validationErrors.push({
        dimId: outId,
        canonicalDimId: canonicalId,
        reasons: upstreamCheck.stale ? [...reasons, 'upstream_changed'] : reasons,
      });
    }

    const prevBasedOnFirst = typeof p.raw.basedOnC1Digest === 'string'
      ? p.raw.basedOnC1Digest
      : (typeof p.raw.basedOnD1Digest === 'string' ? p.raw.basedOnD1Digest : null);
    const nextBasedOnFirst = (canonicalId === 'C2' || canonicalId === 'C3')
      ? (status === 'completed' ? c1Digest : prevBasedOnFirst)
      : undefined;

    const metaKeys = clarifyDimMetaKeys(canonicalId);
    const defaultTitle = useLegacyOutputKeys ? p.meta.legacyTitle : p.meta.title;
    const explicitTitleRaw = typeof p.raw.title === 'string' ? p.raw.title.trim() : '';
    const titleWasDefault = !explicitTitleRaw || explicitTitleRaw === defaultTitle;
    const titleKey = titleWasDefault ? (useLegacyOutputKeys ? metaKeys.legacyTitle : metaKeys.title) : null;
    const labelKey = useLegacyOutputKeys ? metaKeys.legacyTitle : metaKeys.title;
    const dimRecord = {
      id: outId,
      canonicalId,
      legacyId: p.meta.legacyId,
      title: p.title,
      label: useLegacyOutputKeys ? p.meta.legacyTitle : p.meta.title,
      description: p.meta.description,
      status,
      symbol: STATE_SYMBOLS[status],
      confirmed: status === 'completed',
      proposed: status === 'proposed',
      conclusion: p.conclusion,
      evidence: p.evidenceInfo.normalized,
      evidenceValid: p.evidenceInfo.valid,
      evidenceDigest: p.evidenceInfo.digest,
      ...(titleKey ? { titleI18nKey: titleKey, titleI18nParams: {} } : {}),
      labelI18nKey: labelKey,
      labelI18nParams: {},
      descriptionI18nKey: metaKeys.description,
      descriptionI18nParams: {},
      ...(nextBasedOnFirst !== undefined ? { basedOnD1Digest: nextBasedOnFirst, basedOnC1Digest: nextBasedOnFirst } : {}),
      ...(reworkReason ? { reworkReason } : {}),
      ...(reworkReason ? (reworkReasonI18nKey ? { reworkReasonI18nKey, reworkReasonI18nParams: reworkReasonI18nParams || {} } : {}) : {}),
      ...(p.lockedUserEdits ? { lockedUserEdits: p.lockedUserEdits } : {}),
    };
    normalizedDims[outId] = dimRecord;
    canonicalDims[canonicalId] = { ...dimRecord, id: canonicalId };
  };

  finalizeDim('C1', { stale: false, reason: null });

  for (const cid of ['C2', 'C3']) {
    const rawDim = preNormalized[cid].raw;
    const prevFirstDigest = typeof rawDim.basedOnC1Digest === 'string'
      ? rawDim.basedOnC1Digest
      : (typeof rawDim.basedOnD1Digest === 'string' ? rawDim.basedOnD1Digest : null);
    const staleByDigest = Boolean(prevFirstDigest && prevFirstDigest !== c1Digest);
    const staleByParentRework = everCanonicalSet.has(cid) && canonicalDims.C1.status === 'rework';
    finalizeDim(cid, {
      stale: staleByDigest || staleByParentRework,
      reason: '前序第 1 维（工具定位与范围）口径已变动，请重新核对本维依据与结论。',
      reasonKey: CLARIFY_I18N_KEYS.rework_upstream_c1,
    });
  }

  const upstream123Digest = digestClarifyPayload({
    d1Digest: c1Digest,
    d2: { conclusion: canonicalDims.C2.conclusion, evidenceDigest: canonicalDims.C2.evidenceDigest },
    d3: { conclusion: canonicalDims.C3.conclusion, evidenceDigest: canonicalDims.C3.evidenceDigest },
  });

  const rawC4 = preNormalized.C4.raw;
  const prevUpstreamDigest = typeof rawC4.basedOnUpstreamDigest === 'string' ? rawC4.basedOnUpstreamDigest : null;
  const c4StaleByDigest = Boolean(prevUpstreamDigest && prevUpstreamDigest !== upstream123Digest);
  const c4StaleByUpstreamRework = ['C1', 'C2', 'C3'].some(k => canonicalDims[k].status === 'rework');
  finalizeDim('C4', {
    stale: c4StaleByDigest || c4StaleByUpstreamRework,
    reason: '前序范围、依据或完成标准发生改动，操作步骤与红线须同步复核。',
    reasonKey: CLARIFY_I18N_KEYS.rework_upstream_c4,
  });
  const c4OutKey = outputKeyFor('C4');
  const nextC4Upstream = canonicalDims.C4.status === 'completed'
    ? upstream123Digest
    : (rawC4.basedOnUpstreamDigest ?? null);
  normalizedDims[c4OutKey].basedOnUpstreamDigest = nextC4Upstream;
  canonicalDims.C4.basedOnUpstreamDigest = nextC4Upstream;

  // 动态子问题校验与级联回滚
  const rawSubs = Array.isArray(draft.subQuestions) ? draft.subQuestions : [];
  const normalizedSubQuestions = [];
  for (let idx = 0; idx < rawSubs.length; idx += 1) {
    const sq = rawSubs[idx];
    if (!sq || typeof sq !== 'object') continue;
    const subId = normalizeSliceId(sq.id || `sq-${idx + 1}`);
    const parentCanonicalId = normalizeClarifyDimId(sq.parentDimId, 'C4');
    const parentOutId = outputKeyFor(parentCanonicalId);
    if (sq.status === 'completed' || sq.everCompleted === true) everSubSet.add(subId);

    const sqTitle = mask(sq.question || sq.title || subId).trim();
    const sqConclusion = mask(sq.conclusion || '').trim();
    const sqConcValid = Boolean(sqConclusion && !isFillerStatement(sqConclusion) && countEffectiveClarifyChars(sqConclusion) >= 8);
    const parentNode = canonicalDims[parentCanonicalId];
    const sqEvidence = normalizeClarifyEvidence(
      sq.evidence !== undefined ? sq.evidence : (sq.evidenceOrCriteria ?? parentNode?.evidence),
      { repoRoot, extraSecrets },
    );

    const parentDigest = digestClarifyPayload({
      status: parentNode?.status,
      conclusion: parentNode?.conclusion,
      evidenceDigest: parentNode?.evidenceDigest,
    });
    const prevParentDigest = typeof sq.basedOnParentDigest === 'string' ? sq.basedOnParentDigest : null;
    const sqStale = Boolean(
      (prevParentDigest && prevParentDigest !== parentDigest)
      || parentNode?.status === 'rework',
    );
    const sqReconfirm = sq.reconfirm === true || rawReconfirm === subId;
    const sqStructValid = sq.confirmed === true && sqConcValid && sqEvidence.valid;
    const wasEver = everSubSet.has(subId);

    let sqStatus;
    let sqReason = null;
    let sqReasonKey = null;
    let sqReasonParams = null;
    if (sqStale && wasEver && !sqReconfirm) {
      sqStatus = 'rework';
      sqReason = `父维 ${parentOutId} 已调整或待复核，子问题需重新确认。`;
      sqReasonKey = CLARIFY_I18N_KEYS.sub_rework_parent;
      sqReasonParams = { parent: parentOutId };
    } else if (sqStructValid && (!sqStale || sqReconfirm)) {
      sqStatus = 'completed';
      everSubSet.add(subId);
    } else if (wasEver) {
      sqStatus = 'rework';
      sqReason = '子问题待补充有效结论与依据。';
      sqReasonKey = CLARIFY_I18N_KEYS.sub_rework_incomplete;
      sqReasonParams = {};
    } else if (!sq.confirmed && (sq.status === 'proposed' || sq.proposed === true) && sqConcValid) {
      sqStatus = 'proposed';
    } else {
      sqStatus = 'pending';
    }

    normalizedSubQuestions.push({
      id: subId,
      parentDimId: parentOutId,
      parentCanonicalDimId: parentCanonicalId,
      question: sqTitle,
      title: sqTitle,
      status: sqStatus,
      symbol: STATE_SYMBOLS[sqStatus],
      confirmed: sqStatus === 'completed',
      proposed: sqStatus === 'proposed',
      conclusion: sqConclusion,
      evidence: sqEvidence.normalized,
      basedOnParentDigest: sqStatus === 'completed' ? parentDigest : (sq.basedOnParentDigest ?? null),
      ...(sqReason ? { reworkReason: sqReason } : {}),
      ...(sqReason && sqReasonKey ? { reworkReasonI18nKey: sqReasonKey, reworkReasonI18nParams: sqReasonParams || {} } : {}),
    });
  }

  const outDimOrder = CLARIFY_CANONICAL_DIM_IDS.map(outputKeyFor);
  const remainingRequiredDims = outDimOrder.filter(id => normalizedDims[id].status !== 'completed').length;
  const openSubQuestionsCount = normalizedSubQuestions.filter(q => q.status !== 'completed').length;
  const confirmedCount = outDimOrder.filter(id => normalizedDims[id].status === 'completed').length;
  const proposedCount = outDimOrder.filter(id => normalizedDims[id].status === 'proposed').length;
  const reworkDimIds = outDimOrder.filter(id => normalizedDims[id].status === 'rework');
  const everCompletedOut = [
    ...[...everCanonicalSet].map(outputKeyFor),
    ...everSubSet,
  ];

  return projectA2Value({
    ok: true,
    dimensionSchema: useLegacyOutputKeys ? 'legacy_d1_d4' : 'canonical_c1_c4',
    dimensions: normalizedDims,
    canonicalDimensions: canonicalDims,
    subQuestions: normalizedSubQuestions,
    everCompletedDimIds: everCompletedOut,
    confirmedCount,
    proposedCount,
    totalRequiredDims: 4,
    remainingRequiredDims,
    openSubQuestionsCount,
    remainingQuestionsCount: remainingRequiredDims + openSubQuestionsCount,
    allConfirmed: remainingRequiredDims === 0 && openSubQuestionsCount === 0,
    reworkDimIds,
    d1Digest: c1Digest,
    c1Digest,
    upstream123Digest,
    validationErrors,
    ...(draft.lockedUserEdits && typeof draft.lockedUserEdits === 'object' && !Array.isArray(draft.lockedUserEdits)
      ? { lockedUserEdits: draft.lockedUserEdits }
      : {}),
  }, locale);
}
