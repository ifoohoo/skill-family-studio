// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { lstat, readFile } from 'node:fs/promises';
import { maskSensitiveLiterals } from '../sheet-guard/redaction.mjs';
import {
  RUNTIME_STORE_ERROR_CODES,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  makeStoreError,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';
import { CLARIFY_DIMENSIONS_META, normalizeClarifyDimId, validateAndNormalizeClarifyDraft } from './clarify-draft.mjs';
import { hydrateA2Metadata } from '../i18n/a2-projection.mjs';
import { stripSensitiveFieldsDeep } from './ui-state.mjs';

export const CLARIFY_STATE_SCHEMA_VERSION = 1;

function createEmptyClarifyStateStore(rootDigest = '') {
  return {
    schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    updatedAt: null,
    slices: {},
  };
}

function createEmptyClarifySliceRecord(sliceId = 'default') {
  return {
    sliceId: normalizeSliceId(sliceId || 'default'),
    version: 0,
    clarify: null,
    nextQuestion: null,
    quickOptions: [],
    lockedUserEdits: {},
    migratedFromSessionId: null,
    updatedAt: null,
  };
}

function stripI18nBackedFieldsForDisk(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripI18nBackedFieldsForDisk);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && /I18nKey$/.test(k)) {
      const baseField = k.slice(0, -'I18nKey'.length);
      out[k] = v;
      continue;
    }
    out[k] = stripI18nBackedFieldsForDisk(v);
  }
  for (const k of Object.keys(out)) {
    if (!/I18nKey$/.test(k) || typeof out[k] !== 'string') continue;
    const baseField = k.slice(0, -'I18nKey'.length);
    if (baseField && Object.hasOwn(out, baseField) && typeof out[baseField] === 'string' && /[\u4e00-\u9fff]/.test(out[baseField])) {
      delete out[baseField];
    }
  }
  return out;
}

/**
 * 读取 L4 独立澄清状态文件（runtime/<rootDigest>/clarify-state.json）。
 */
export async function readClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
  locale = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const filePath = await assertSafePathWithinBase(layout.safeBaseBoundary, layout.clarifyStateFile);
  const normSlice = normalizeSliceId(sliceId || 'default');
  let store = createEmptyClarifyStateStore(layout.rootDigest);
  let exists = false;
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink()) {
      throw makeStoreError(RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN, 'clarify-state.json 严禁为符号链接。', 400);
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      store = {
        schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
        rootDigest: String(parsed.rootDigest || layout.rootDigest),
        updatedAt: parsed.updatedAt || null,
        slices: parsed.slices && typeof parsed.slices === 'object' && !Array.isArray(parsed.slices)
          ? parsed.slices
          : {},
      };
      exists = true;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const rawEntry = store.slices?.[normSlice];
  const state = rawEntry && typeof rawEntry === 'object'
    ? {
        ...createEmptyClarifySliceRecord(normSlice),
        ...rawEntry,
        sliceId: normSlice,
        version: Math.max(0, Number.parseInt(rawEntry.version ?? 0, 10) || 0),
        quickOptions: Array.isArray(rawEntry.quickOptions) ? rawEntry.quickOptions.map(String).slice(0, 8) : [],
        lockedUserEdits: rawEntry.lockedUserEdits && typeof rawEntry.lockedUserEdits === 'object' && !Array.isArray(rawEntry.lockedUserEdits)
          ? rawEntry.lockedUserEdits
          : {},
      }
    : createEmptyClarifySliceRecord(normSlice);
  const hydratedState = hydrateA2Metadata(state, locale);
  return {
    ok: true,
    exists,
    initialized: Boolean(exists && (state.version > 0 || state.clarify !== null)),
    filePath,
    layout,
    store,
    sliceId: normSlice,
    version: state.version,
    state: hydratedState,
    clarify: hydratedState.clarify || null,
  };
}

/**
 * 校验并原子写入 L4 独立澄清状态文件（按 sliceId 单份持久化，带单调 version）。
 */
export async function writeClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
  clarifyDraft = null,
  nextQuestion = undefined,
  quickOptions = undefined,
  lockedUserEdits = undefined,
  expectedVersion = undefined,
  migratedFromSessionId = undefined,
  extraSecrets = [],
  preferCanonicalIds = true,
  locale = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    await ensureStudioRuntimeDirs(layout);
    const current = await readClarifyState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, sliceId });
    const normSlice = current.sliceId;
    const prev = current.state;

    if (expectedVersion !== undefined && expectedVersion !== null) {
      const exp = Number(expectedVersion);
      if (!Number.isInteger(exp) || exp !== prev.version) {
        throw makeStoreError(
          'CLARIFY_VERSION_CONFLICT',
          `澄清态版本冲突（期望 version=${String(expectedVersion)}，当前 version=${prev.version}）。`,
          409,
          { currentVersion: prev.version, expectedVersion },
        );
      }
    }

    let nextClarify = prev.clarify;
    if (clarifyDraft === null) {
      nextClarify = null;
    } else if (clarifyDraft && typeof clarifyDraft === 'object' && !Array.isArray(clarifyDraft)) {
      const prevClarify = prev.clarify && typeof prev.clarify === 'object' ? prev.clarify : null;
      const draftInput = { ...clarifyDraft };
      if (prevClarify) {
        if (!Array.isArray(draftInput.everCompletedDimIds) && Array.isArray(prevClarify.everCompletedDimIds)) {
          draftInput.everCompletedDimIds = prevClarify.everCompletedDimIds;
        }
        const rawDims = draftInput.dimensions && typeof draftInput.dimensions === 'object' && !Array.isArray(draftInput.dimensions)
          ? { ...draftInput.dimensions }
          : null;
        if (rawDims) {
          for (const [cid, lid] of [['C2', 'D2'], ['C3', 'D3']]) {
            const key = rawDims[cid] ? cid : (rawDims[lid] ? lid : null);
            const prevDim = prevClarify.canonicalDimensions?.[cid] || prevClarify.dimensions?.[cid] || prevClarify.dimensions?.[lid];
            const prevDigest = prevDim?.basedOnC1Digest || prevDim?.basedOnD1Digest;
            if (key && rawDims[key] && typeof rawDims[key] === 'object' && rawDims[key].basedOnC1Digest === undefined && rawDims[key].basedOnD1Digest === undefined && prevDigest) {
              rawDims[key] = { ...rawDims[key], basedOnC1Digest: prevDigest, basedOnD1Digest: prevDigest };
            }
          }
          const c4Key = rawDims.C4 ? 'C4' : (rawDims.D4 ? 'D4' : null);
          const prevC4 = prevClarify.canonicalDimensions?.C4 || prevClarify.dimensions?.C4 || prevClarify.dimensions?.D4;
          if (c4Key && rawDims[c4Key] && typeof rawDims[c4Key] === 'object' && rawDims[c4Key].basedOnUpstreamDigest === undefined && prevC4?.basedOnUpstreamDigest) {
            rawDims[c4Key] = { ...rawDims[c4Key], basedOnUpstreamDigest: prevC4.basedOnUpstreamDigest };
          }
          draftInput.dimensions = rawDims;
        }
      }
      nextClarify = validateAndNormalizeClarifyDraft(draftInput, {
        repoRoot: layout.rootReal,
        extraSecrets,
        preferCanonicalIds,
        locale,
      });
    }

    const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
    const nowIso = new Date().toISOString();
    const nextVersion = prev.version + 1;
    const persistedClarify = stripI18nBackedFieldsForDisk(nextClarify);
    const nextSliceState = {
      sliceId: normSlice,
      version: nextVersion,
      clarify: persistedClarify,
      nextQuestion: nextQuestion !== undefined
        ? (nextQuestion ? mask(nextQuestion).trim().slice(0, 600) : null)
        : prev.nextQuestion,
      quickOptions: quickOptions !== undefined
        ? (Array.isArray(quickOptions) ? quickOptions.map(q => mask(q).trim().slice(0, 120)).filter(Boolean).slice(0, 8) : [])
        : prev.quickOptions,
      lockedUserEdits: lockedUserEdits !== undefined && lockedUserEdits && typeof lockedUserEdits === 'object' && !Array.isArray(lockedUserEdits)
        ? stripSensitiveFieldsDeep(lockedUserEdits)
        : prev.lockedUserEdits,
      migratedFromSessionId: migratedFromSessionId !== undefined
        ? (migratedFromSessionId ? String(migratedFromSessionId).slice(0, 120) : null)
        : prev.migratedFromSessionId,
      updatedAt: nowIso,
    };

    const nextStore = {
      ...current.store,
      schemaVersion: CLARIFY_STATE_SCHEMA_VERSION,
      rootDigest: layout.rootDigest,
      updatedAt: nowIso,
      slices: {
        ...(current.store.slices || {}),
        [normSlice]: nextSliceState,
      },
    };

    await writeAtomicWithFsync(current.filePath, `${JSON.stringify(nextStore, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    const hydratedState = hydrateA2Metadata(nextSliceState, locale);
    return {
      ok: true,
      sliceId: normSlice,
      version: nextVersion,
      state: hydratedState,
      clarify: hydratedState.clarify || null,
      filePath: current.filePath,
    };
  }, { rootReal: layout.rootReal, owner: 'clarify-state:write' });
}

/**
 * 放弃当前切片的四维澄清态（仅清空 clarify-state.json 对应切片，不触碰任何会话 turns/messages）。
 */
export async function abandonClarifyState({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sliceId = 'default',
} = {}) {
  const res = await writeClarifyState({
    workspaceRoot,
    homeDir,
    runtimeBaseDir,
    sliceId,
    clarifyDraft: null,
    nextQuestion: null,
    quickOptions: [],
    lockedUserEdits: {},
  });
  return {
    ok: true,
    abandoned: true,
    sliceId: res.sliceId,
    version: res.version,
    state: res.state,
    clarify: null,
    clarifyTreeDraft: null,
  };
}

/**
 * 一次性幂等迁移旧会话文件中的 clarifyTreeDraft 至 L4 clarify-state.json：
 * 仅当 clarify-state.json 对应切片尚未初始化且 legacyDraft 非空时写入，绝不覆盖已有 L4 澄清态。
 */
export async function migrateLegacySessionClarifyDraftOnce({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  sessionId = null,
  legacyDraft = null,
  sliceId = 'default',
  extraSecrets = [],
} = {}) {
  if (!legacyDraft || typeof legacyDraft !== 'object' || Array.isArray(legacyDraft)) {
    return { ok: true, migrated: false, reason: 'empty_legacy_draft' };
  }
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  return await enqueueForRoot(layout.rootDigest, async () => {
    const current = await readClarifyState({ workspaceRoot: layout.rootReal, homeDir, runtimeBaseDir, sliceId });
    if (current.initialized) {
      return {
        ok: true,
        migrated: false,
        reason: 'already_initialized',
        version: current.version,
        clarify: current.clarify,
      };
    }
    const written = await writeClarifyState({
      workspaceRoot: layout.rootReal,
      homeDir,
      runtimeBaseDir,
      sliceId,
      clarifyDraft: legacyDraft,
      migratedFromSessionId: sessionId || 'legacy-session',
      extraSecrets,
      preferCanonicalIds: false,
    });
    return {
      ok: true,
      migrated: true,
      version: written.version,
      clarify: written.clarify,
      migratedFromSessionId: sessionId || 'legacy-session',
    };
  }, { rootReal: layout.rootReal, owner: 'clarify-state:migrate' });
}

const GRILL_ME_TAIL_FENCE_RE = /```studio-tail[ \t]*\r?\n([\s\S]*?)```/gi;
const FORBIDDEN_MODEL_SIGNOFF_KEYS = Object.freeze([
  'confirmed',
  'readyForSignoff',
  'ready_for_signoff',
  'allConfirmed',
  'reconfirm',
]);

/**
 * 解析 grill-me 动态追问输出末尾的哨兵围栏 ```studio-tail JSON 块：
 * 1. 仅读取最后一次出现的 ```studio-tail 围栏，避免误解析正文中举例的前序块；
 * 2. 强制剥离并忽略模型输出的 confirmed / readyForSignoff / allConfirmed（签字权独占归属人类）；
 * 3. 解析失败时返回 { ok: false, fallbackPlainText: true }，不抛异常、不污染状态。
 */
export function parseGrillMeTailBlock(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) {
    return { ok: false, fallbackPlainText: true, reason: 'empty_text', tailBlock: null, ignoredForbiddenFields: [] };
  }
  const matches = [];
  GRILL_ME_TAIL_FENCE_RE.lastIndex = 0;
  let m;
  while ((m = GRILL_ME_TAIL_FENCE_RE.exec(raw)) !== null) {
    matches.push(m[1]);
  }
  if (matches.length === 0) {
    return { ok: false, fallbackPlainText: true, reason: 'no_studio_tail_fence', tailBlock: null, ignoredForbiddenFields: [] };
  }
  const lastRawJson = String(matches[matches.length - 1] ?? '').trim();
  let parsed;
  try {
    parsed = JSON.parse(lastRawJson);
  } catch {
    return { ok: false, fallbackPlainText: true, reason: 'invalid_json', tailBlock: null, ignoredForbiddenFields: [] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, fallbackPlainText: true, reason: 'not_an_object', tailBlock: null, ignoredForbiddenFields: [] };
  }

  const ignoredForbiddenFields = [];
  for (const key of FORBIDDEN_MODEL_SIGNOFF_KEYS) {
    if (Object.hasOwn(parsed, key)) {
      ignoredForbiddenFields.push(key);
    }
  }

  const rawBaseVersion = parsed.baseVersion;
  const baseVersion = (rawBaseVersion === null || rawBaseVersion === undefined)
    ? null
    : (Number.isInteger(Number(rawBaseVersion)) ? Number(rawBaseVersion) : null);

  const proposals = [];
  if (Array.isArray(parsed.proposals)) {
    for (const rawProp of parsed.proposals) {
      if (!rawProp || typeof rawProp !== 'object' || Array.isArray(rawProp)) continue;
      for (const key of FORBIDDEN_MODEL_SIGNOFF_KEYS) {
        if (Object.hasOwn(rawProp, key) && !ignoredForbiddenFields.includes(`proposal.${key}`)) {
          ignoredForbiddenFields.push(`proposal.${key}`);
        }
      }
      if (rawProp.status === 'completed' && !ignoredForbiddenFields.includes('proposal.status=completed')) {
        ignoredForbiddenFields.push('proposal.status=completed');
      }
      const dimId = normalizeClarifyDimId(rawProp.dimId ?? rawProp.id);
      if (!dimId) continue;
      const conclusion = typeof rawProp.conclusion === 'string' ? rawProp.conclusion.trim().slice(0, 1200) : '';
      const title = typeof rawProp.title === 'string' ? rawProp.title.trim().slice(0, 160) : undefined;
      const evidence = Array.isArray(rawProp.evidence)
        ? rawProp.evidence.slice(0, 12)
        : (rawProp.evidence !== undefined && rawProp.evidence !== null ? [rawProp.evidence] : []);
      proposals.push({
        dimId,
        ...(title ? { title } : {}),
        conclusion,
        evidence,
      });
    }
  }

  const nextQuestion = typeof parsed.nextQuestion === 'string' && parsed.nextQuestion.trim()
    ? parsed.nextQuestion.trim().slice(0, 600)
    : null;
  const quickOptions = Array.isArray(parsed.quickOptions)
    ? parsed.quickOptions.map(x => String(x ?? '').trim().slice(0, 120)).filter(Boolean).slice(0, 8)
    : [];

  return {
    ok: true,
    fallbackPlainText: false,
    matchedFenceCount: matches.length,
    ignoredForbiddenFields,
    tailBlock: {
      baseVersion,
      proposals,
      nextQuestion,
      quickOptions,
    },
  };
}

/**
 * 将解析后的 grill-me 尾块提案安全合入当前澄清态（纯函数）：
 * - baseVersion 过期时直接丢弃（stale: true），绝不写脏；
 * - 强制忽略模型任何 confirmed/readyForSignoff 字段，仅写入 proposed 中间态；
 * - 已由人类 confirmed 的维度不被模型提案覆盖；
 * - 解析失败平滑降级纯文本且保持原状态不变。
 */
export function applyGrillMeProposals({
  currentState = null,
  tailBlock = null,
  repoRoot = null,
  extraSecrets = [],
} = {}) {
  let resolvedParsed;
  if (typeof tailBlock === 'string') {
    resolvedParsed = parseGrillMeTailBlock(tailBlock);
  } else if (tailBlock && typeof tailBlock === 'object' && Object.hasOwn(tailBlock, 'ok') && Object.hasOwn(tailBlock, 'tailBlock')) {
    resolvedParsed = tailBlock;
  } else if (tailBlock && typeof tailBlock === 'object' && !Array.isArray(tailBlock)) {
    // 直接传入对象形态时也执行同口径禁用字段剥离
    const reParsed = parseGrillMeTailBlock(`\`\`\`studio-tail\n${JSON.stringify(tailBlock)}\n\`\`\``);
    resolvedParsed = reParsed;
  } else {
    resolvedParsed = { ok: false, fallbackPlainText: true, reason: 'missing_tail_block', tailBlock: null, ignoredForbiddenFields: [] };
  }

  const baseState = currentState && typeof currentState === 'object'
    ? currentState
    : createEmptyClarifySliceRecord('default');
  const currentVersion = Math.max(0, Number.parseInt(baseState.version ?? 0, 10) || 0);

  if (!resolvedParsed.ok || !resolvedParsed.tailBlock) {
    return {
      ok: false,
      applied: false,
      stale: false,
      fallbackPlainText: true,
      reason: resolvedParsed.reason || 'parse_failed',
      version: currentVersion,
      state: baseState,
      clarify: baseState.clarify || null,
      ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
    };
  }

  const tb = resolvedParsed.tailBlock;
  if (tb.baseVersion !== null && tb.baseVersion !== undefined && tb.baseVersion !== currentVersion) {
    return {
      ok: false,
      applied: false,
      stale: true,
      fallbackPlainText: false,
      reason: 'stale_base_version',
      baseVersion: tb.baseVersion,
      currentVersion,
      version: currentVersion,
      state: baseState,
      clarify: baseState.clarify || null,
      ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
    };
  }

  const existingClarify = baseState.clarify && typeof baseState.clarify === 'object'
    ? baseState.clarify
    : null;
  const nextDims = {};
  for (const meta of CLARIFY_DIMENSIONS_META) {
    const prevDim = existingClarify?.canonicalDimensions?.[meta.id]
      || existingClarify?.dimensions?.[meta.id]
      || existingClarify?.dimensions?.[meta.legacyId]
      || {};
    nextDims[meta.id] = { ...prevDim, id: meta.id };
  }

  for (const prop of tb.proposals || []) {
    const dimId = normalizeClarifyDimId(prop.dimId);
    if (!dimId) continue;
    const prevDim = nextDims[dimId] || {};
    // 已由人类签字确认的维度不被模型自动覆盖
    if (prevDim.status === 'completed' && prevDim.confirmed === true) {
      continue;
    }
    nextDims[dimId] = {
      ...prevDim,
      id: dimId,
      ...(prop.title ? { title: prop.title } : {}),
      conclusion: prop.conclusion || prevDim.conclusion || '',
      evidence: prop.evidence && prop.evidence.length > 0 ? prop.evidence : (prevDim.evidence ?? []),
      confirmed: false,
      proposed: true,
      status: 'proposed',
      source: 'model_proposal',
    };
  }

  const validatedClarify = validateAndNormalizeClarifyDraft(
    {
      dimensions: nextDims,
      subQuestions: Array.isArray(existingClarify?.subQuestions) ? existingClarify.subQuestions : [],
      everCompletedDimIds: Array.isArray(existingClarify?.everCompletedDimIds) ? existingClarify.everCompletedDimIds : [],
      lockedUserEdits: baseState.lockedUserEdits || existingClarify?.lockedUserEdits || {},
    },
    { repoRoot, extraSecrets, preferCanonicalIds: true },
  );

  const nextVersion = currentVersion + 1;
  const nextState = {
    ...baseState,
    version: nextVersion,
    clarify: validatedClarify,
    nextQuestion: tb.nextQuestion !== null ? tb.nextQuestion : (baseState.nextQuestion ?? null),
    quickOptions: tb.quickOptions.length > 0 ? tb.quickOptions : (baseState.quickOptions || []),
    updatedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    applied: true,
    stale: false,
    fallbackPlainText: false,
    version: nextVersion,
    clarify: validatedClarify,
    state: nextState,
    nextQuestion: nextState.nextQuestion,
    quickOptions: nextState.quickOptions,
    ignoredForbiddenFields: resolvedParsed.ignoredForbiddenFields || [],
  };
}

// ─── L4 pending-confirm.json 治理态持久化 ───
