// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-017
// @feature STU012
// @feature STU020
// @scenario S-017
// @scenario S-025

import { randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { maskSensitiveLiterals } from '../sheet-guard/redaction.mjs';
import {
  CANONICAL_HOST_ALIASES,
  FORBIDDEN_KEYS,
  RUNTIME_STORE_ERROR_CODES,
  SENSITIVE_STATE_KEYS,
  STUDIO_UI_STATE_SCHEMA_VERSION,
  VALID_ACTIVE_SCREENS,
  VALID_ARTIFACT_KINDS,
  VALID_BATCH_STATUSES,
  VALID_CONSUMER_MODES,
  VALID_DENSITY_AUTO_REASONS,
  VALID_DENSITY_MODES,
  VALID_DEV_TABS,
  VALID_ENTRY_ROLES,
  VALID_FOCUS_STEPS,
  VALID_HANDOFF_STATUSES,
  VALID_PREVIEW_ROLES,
  VALID_RIGHT_PANE_KINDS,
  VALID_RIGHT_TABS,
  VALID_SECURITY_TIERS,
  VALID_SLICE_RUN_STATUSES,
  VALID_TRI_VIEWS,
  assertSafePathWithinBase,
  enqueueForRoot,
  ensureStudioRuntimeDirs,
  hasForbiddenKeysDeep,
  makeStoreError,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from './core.mjs';
import { loadBoundCredentialSecrets } from './credentials.mjs';
import { readCurrentReleasePointer } from './releases.mjs';
import { hydrateA2Metadata } from '../i18n/a2-projection.mjs';

export function createDefaultSliceState(rawSliceId = 'primary-slice', overrides = {}) {
  const effectiveOverrides = rawSliceId && typeof rawSliceId === 'object' && !Array.isArray(rawSliceId)
    ? rawSliceId
    : (overrides && typeof overrides === 'object' ? overrides : {});
  const rawId = rawSliceId && typeof rawSliceId === 'object' && !Array.isArray(rawSliceId)
    ? (effectiveOverrides.sliceId || effectiveOverrides.displayName || 'primary-slice')
    : rawSliceId;
  const sliceId = normalizeSliceId(rawId);
  const nowIso = new Date().toISOString();
  return {
    sliceId,
    displayName: typeof effectiveOverrides.displayName === 'string' && effectiveOverrides.displayName.trim()
      ? effectiveOverrides.displayName.trim()
      : sliceId,
    skillTitle: typeof effectiveOverrides.skillTitle === 'string' ? effectiveOverrides.skillTitle : '',
    orderIndex: Number.isInteger(effectiveOverrides.orderIndex) ? effectiveOverrides.orderIndex : 0,
    artifactKind: VALID_ARTIFACT_KINDS.has(effectiveOverrides.artifactKind)
      ? effectiveOverrides.artifactKind
      : 'skill_assistant',
    subProfile: effectiveOverrides.subProfile === 'cost_modeler' ? 'cost_modeler' : null,
    carrierDetachedFromSkillRepo: Boolean(effectiveOverrides.carrierDetachedFromSkillRepo),
    dependsOnSliceIds: Array.isArray(effectiveOverrides.dependsOnSliceIds)
      ? [...new Set(effectiveOverrides.dependsOnSliceIds.map(normalizeSliceId))]
      : [],
    contractVersion: Number.isInteger(effectiveOverrides.contractVersion) && effectiveOverrides.contractVersion > 0
      ? effectiveOverrides.contractVersion
      : 1,
    requiredUpstreamContracts: (
      effectiveOverrides.requiredUpstreamContracts
      && typeof effectiveOverrides.requiredUpstreamContracts === 'object'
      && !Array.isArray(effectiveOverrides.requiredUpstreamContracts)
    )
      ? { ...effectiveOverrides.requiredUpstreamContracts }
      : {},
    needsReverify: Boolean(effectiveOverrides.needsReverify),
    reverifyReason: typeof effectiveOverrides.reverifyReason === 'string' ? effectiveOverrides.reverifyReason : null,
    focusStep: VALID_FOCUS_STEPS.has(effectiveOverrides.focusStep) ? effectiveOverrides.focusStep : 'chat',
    sessionId: typeof effectiveOverrides.sessionId === 'string' && effectiveOverrides.sessionId.trim()
      ? effectiveOverrides.sessionId.trim()
      : `sess-${randomUUID().slice(0, 8)}`,
    sampleSourceMeta: effectiveOverrides.sampleSourceMeta && typeof effectiveOverrides.sampleSourceMeta === 'object'
      ? {
          fileName: String(effectiveOverrides.sampleSourceMeta.fileName || ''),
          selectedSheetNames: Array.isArray(effectiveOverrides.sampleSourceMeta.selectedSheetNames)
            ? effectiveOverrides.sampleSourceMeta.selectedSheetNames.map(String)
            : (Array.isArray(effectiveOverrides.sampleSourceMeta.selectedSheets)
              ? effectiveOverrides.sampleSourceMeta.selectedSheets.map(String)
              : []),
          excludedSheetNames: Array.isArray(effectiveOverrides.sampleSourceMeta.excludedSheetNames)
            ? effectiveOverrides.sampleSourceMeta.excludedSheetNames.map(String)
            : [],
          usedSyntheticSurrogate: Boolean(
            effectiveOverrides.sampleSourceMeta.usedSyntheticSurrogate
            ?? effectiveOverrides.sampleSourceMeta.usedSurrogate,
          ),
        }
      : null,
    chatInput: typeof effectiveOverrides.chatInput === 'string' ? effectiveOverrides.chatInput : '',
    chatMessages: Array.isArray(effectiveOverrides.chatMessages) ? effectiveOverrides.chatMessages : [],
    distilled: effectiveOverrides.distilled ?? null,
    runningStage: effectiveOverrides.runningStage ?? null,
    jobId: effectiveOverrides.jobId ?? null,
    runStatus: VALID_SLICE_RUN_STATUSES.has(effectiveOverrides.runStatus) ? effectiveOverrides.runStatus : 'idle',
    pauseSupplementDraft: typeof effectiveOverrides.pauseSupplementDraft === 'string'
      ? effectiveOverrides.pauseSupplementDraft
      : '',
    lastCheckpointCard: effectiveOverrides.lastCheckpointCard ?? null,
    theater: effectiveOverrides.theater && typeof effectiveOverrides.theater === 'object'
      ? effectiveOverrides.theater
      : {
          draft: { status: 'idle', note: '' },
          deterministic: { status: 'idle', note: '' },
          review: { status: 'idle', note: '' },
          ready: { status: 'idle', note: '' },
        },
    liveBroadcast: typeof effectiveOverrides.liveBroadcast === 'string' ? effectiveOverrides.liveBroadcast : '',
    techLogExpanded: Boolean(effectiveOverrides.techLogExpanded),
    decisionCard: effectiveOverrides.decisionCard ?? null,
    decisionAnswers: effectiveOverrides.decisionAnswers && typeof effectiveOverrides.decisionAnswers === 'object'
      ? { ...effectiveOverrides.decisionAnswers }
      : {},
    lockedUserEdits: effectiveOverrides.lockedUserEdits && typeof effectiveOverrides.lockedUserEdits === 'object'
      ? { ...effectiveOverrides.lockedUserEdits }
      : {},
    pendingConflictPrompts: Array.isArray(effectiveOverrides.pendingConflictPrompts)
      ? effectiveOverrides.pendingConflictPrompts
      : [],
    legacyCarrierNotes: Array.isArray(effectiveOverrides.legacyCarrierNotes)
      ? effectiveOverrides.legacyCarrierNotes
      : [],
    blindEvalItems: Array.isArray(effectiveOverrides.blindEvalItems) ? effectiveOverrides.blindEvalItems : [],
    blindTested: Boolean(effectiveOverrides.blindTested),
    evalPassed: Boolean(effectiveOverrides.evalPassed),
    ...(typeof effectiveOverrides.evaluatedAt === 'string' && effectiveOverrides.evaluatedAt.trim()
      ? { evaluatedAt: effectiveOverrides.evaluatedAt.trim() }
      : {}),
    ...(Number.isInteger(effectiveOverrides.evaluatedCaseCount) && effectiveOverrides.evaluatedCaseCount >= 0
      ? { evaluatedCaseCount: effectiveOverrides.evaluatedCaseCount }
      : {}),
    ...(typeof effectiveOverrides.evalReceiptDigest === 'string' && effectiveOverrides.evalReceiptDigest.trim()
      ? { evalReceiptDigest: effectiveOverrides.evalReceiptDigest.trim() }
      : {}),
    humanOracleDigest: typeof effectiveOverrides.humanOracleDigest === 'string' ? effectiveOverrides.humanOracleDigest : null,
    baselineScore: effectiveOverrides.baselineScore ?? null,
    latestScore: effectiveOverrides.latestScore ?? null,
    verificationCard: effectiveOverrides.verificationCard ?? null,
    activationResult: effectiveOverrides.activationResult ?? null,
    verifiedReleaseId: typeof effectiveOverrides.verifiedReleaseId === 'string' ? effectiveOverrides.verifiedReleaseId : null,
    ...(typeof effectiveOverrides.versionLabel === 'string' && effectiveOverrides.versionLabel.trim()
      ? { versionLabel: effectiveOverrides.versionLabel.trim() }
      : {}),
    ...(effectiveOverrides.iterationDraft && typeof effectiveOverrides.iterationDraft === 'object' && !Array.isArray(effectiveOverrides.iterationDraft)
      ? { iterationDraft: { ...effectiveOverrides.iterationDraft } }
      : {}),
    ...(typeof effectiveOverrides.activeClarifySessionId === 'string' && effectiveOverrides.activeClarifySessionId.trim()
      ? { activeClarifySessionId: effectiveOverrides.activeClarifySessionId.trim().slice(0, 120) }
      : {}),
    draftDirty: Boolean(effectiveOverrides.draftDirty),
    updatedAt: typeof effectiveOverrides.updatedAt === 'string' ? effectiveOverrides.updatedAt : nowIso,
  };
}

export function createEmptyUiState({
  rootDigest,
  triView = 'wizard',
  consumerLockMode = 'editable',
  developerDetailsExpanded = false,
  securityTier = 'public',
  slices = null,
  activeWizardSliceId = null,
} = {}) {
  const wizardBySlice = {};
  if (Array.isArray(slices)) {
    for (const s of slices) {
      if (!s || typeof s !== 'object') continue;
      const cleaned = stripSensitiveFieldsDeep(s);
      const norm = normalizeSliceId(cleaned.sliceId || cleaned.displayName || 'primary-slice');
      wizardBySlice[norm] = createDefaultSliceState(norm, cleaned);
    }
  } else if (slices && typeof slices === 'object') {
    for (const [k, s] of Object.entries(slices)) {
      if (!s || typeof s !== 'object') continue;
      const cleaned = stripSensitiveFieldsDeep(s);
      const norm = normalizeSliceId(k);
      wizardBySlice[norm] = createDefaultSliceState(norm, cleaned);
    }
  }
  const firstSliceId = Object.keys(wizardBySlice)[0] || null;
  return {
    schemaVersion: STUDIO_UI_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || ''),
    savedAt: new Date().toISOString(),
    triView: VALID_TRI_VIEWS.has(triView) ? triView : 'wizard',
    developerDetailsExpanded: Boolean(developerDetailsExpanded),
    consumerLockMode: VALID_CONSUMER_MODES.has(consumerLockMode) ? consumerLockMode : 'editable',
    securityTier: VALID_SECURITY_TIERS.has(securityTier) ? securityTier : 'public',
    activeWizardSliceId: activeWizardSliceId ? normalizeSliceId(activeWizardSliceId) : firstSliceId,
    overviewCursor: {
      inspectedSliceId: null,
      highlightedEdge: null,
      devDetailsActiveTab: 'workbench',
    },
    dailyRunCursor: {
      activeRunSliceId: firstSliceId,
      activeBatchJobId: null,
      pinnedBatchReleaseId: null,
      batchProgress: { completed: 0, total: 0, status: 'idle' },
      selectedBundleId: null,
      selectedFindingId: null,
    },
    wizardBySlice,
  };
}

export function stripSensitiveFieldsDeep(value, seen = new Set()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => stripSensitiveFieldsDeep(item, seen));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k) || SENSITIVE_STATE_KEYS.has(k)) continue;
      out[k] = stripSensitiveFieldsDeep(v, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function normalizeCanonicalHostIdSafe(rawHost, fallback = 'antigravity') {
  const key = String(rawHost ?? '').trim().toLowerCase();
  if (!key) return fallback;
  return CANONICAL_HOST_ALIASES.get(key) || fallback;
}

export function normalizeReturnSampleItem(rawItem) {
  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;
  const cleanTodo = stripSensitiveFieldsDeep(rawItem);
  return {
    ...(typeof cleanTodo.returnId === 'string' && cleanTodo.returnId.trim()
      ? { returnId: cleanTodo.returnId.trim().slice(0, 80) }
      : {}),
    sampleId: String(cleanTodo.sampleId ?? '').slice(0, 120),
    summary: String(cleanTodo.summary ?? '').slice(0, 400),
    ...(typeof cleanTodo.summaryI18nKey === 'string' && cleanTodo.summaryI18nKey.trim()
      ? { summaryI18nKey: cleanTodo.summaryI18nKey.trim().slice(0, 120) }
      : {}),
    ...(cleanTodo.summaryI18nParams && typeof cleanTodo.summaryI18nParams === 'object' && !Array.isArray(cleanTodo.summaryI18nParams)
      ? { summaryI18nParams: { ...cleanTodo.summaryI18nParams } }
      : {}),
    ...(typeof cleanTodo.oldCat === 'string' ? { oldCat: cleanTodo.oldCat.slice(0, 80) } : {}),
    ...(typeof cleanTodo.targetCat === 'string' ? { targetCat: cleanTodo.targetCat.slice(0, 80) } : {}),
    ...(['clarify', 'design', 'build', 'verify'].includes(cleanTodo.targetStage)
      ? { targetStage: cleanTodo.targetStage }
      : {}),
    colleagueNote: String(cleanTodo.colleagueNote ?? '').slice(0, 1000),
    sourceSliceId: cleanTodo.sourceSliceId ? normalizeSliceId(cleanTodo.sourceSliceId) : 'primary-slice',
    source: cleanTodo.source === 'feedback_pack' ? 'feedback_pack' : 'local',
    resolved: Boolean(cleanTodo.resolved),
    ...(typeof cleanTodo.resolvedAt === 'string' && cleanTodo.resolvedAt.trim()
      ? { resolvedAt: cleanTodo.resolvedAt.trim().slice(0, 64) }
      : {}),
    returnedAt: typeof cleanTodo.returnedAt === 'string' && cleanTodo.returnedAt.trim()
      ? cleanTodo.returnedAt.trim().slice(0, 64)
      : new Date().toISOString(),
  };
}

function sanitizeOptionalV8UiFields(src, rootStateOut) {
  const out = rootStateOut;
  if (VALID_ACTIVE_SCREENS.has(src.activeScreen)) {
    out.activeScreen = src.activeScreen;
  }
  if (typeof src.activeScenario === 'string' && src.activeScenario.trim()) {
    out.activeScenario = src.activeScenario.trim().slice(0, 120);
  }
  if (typeof src.sidebarCollapsed === 'boolean') {
    out.sidebarCollapsed = src.sidebarCollapsed;
  }
  if (typeof src.rightCanvasOpen === 'boolean') {
    out.rightCanvasOpen = src.rightCanvasOpen;
  }
  if (VALID_RIGHT_TABS.has(src.rightTab)) {
    out.rightTab = src.rightTab;
  }
  if (VALID_ENTRY_ROLES.has(src.entryRole)) {
    out.entryRole = src.entryRole;
  }
  if (VALID_DENSITY_MODES.has(src.densityMode)) {
    out.densityMode = src.densityMode;
  }
  if (typeof src.densityLockedByUser === 'boolean') {
    out.densityLockedByUser = src.densityLockedByUser;
  }
  if (typeof src.densityLockedAt === 'string' && src.densityLockedAt.trim()) {
    out.densityLockedAt = src.densityLockedAt.trim().slice(0, 64);
  }
  if (VALID_DENSITY_AUTO_REASONS.has(src.densityAutoReason)) {
    out.densityAutoReason = src.densityAutoReason;
  }
  if (VALID_PREVIEW_ROLES.has(src.previewRole)) {
    out.previewRole = src.previewRole;
  }
  if (Array.isArray(src.returnSamples)) {
    const normalizedQueue = src.returnSamples
      .map(normalizeReturnSampleItem)
      .filter(Boolean)
      .slice(0, 200);
    out.returnSamples = normalizedQueue;
    const firstOpen = normalizedQueue.find(item => !item.resolved) || null;
    out.returnedSampleTodo = firstOpen ? { ...firstOpen } : null;
  } else if (src.returnedSampleTodo === null) {
    out.returnSamples = [];
    out.returnedSampleTodo = null;
  } else if (src.returnedSampleTodo && typeof src.returnedSampleTodo === 'object' && !Array.isArray(src.returnedSampleTodo)) {
    const normalizedSingle = normalizeReturnSampleItem(src.returnedSampleTodo);
    out.returnSamples = normalizedSingle ? [normalizedSingle] : [];
    out.returnedSampleTodo = normalizedSingle && !normalizedSingle.resolved ? { ...normalizedSingle } : null;
  }
  if (src.dailyBatchDisposition === null) {
    out.dailyBatchDisposition = null;
  } else if (src.dailyBatchDisposition && typeof src.dailyBatchDisposition === 'object' && !Array.isArray(src.dailyBatchDisposition)) {
    const cleanDisp = stripSensitiveFieldsDeep(src.dailyBatchDisposition);
    out.dailyBatchDisposition = {
      fileName: String(cleanDisp.fileName ?? '').slice(0, 180),
      totalRows: Math.max(0, Number.parseInt(cleanDisp.totalRows ?? 0, 10) || 0),
      cleanRows: Math.max(0, Number.parseInt(cleanDisp.cleanRows ?? 0, 10) || 0),
      manualOverridden: Boolean(cleanDisp.manualOverridden),
      returnedReceiptId: cleanDisp.returnedReceiptId ? String(cleanDisp.returnedReceiptId).slice(0, 80) : null,
      disposition: cleanDisp.disposition === 'hold_batch' ? 'hold_batch' : 'hold_single',
    };
  }
  if (src.handoffReceipt === null) {
    out.handoffReceipt = null;
  } else if (src.handoffReceipt && typeof src.handoffReceipt === 'object' && !Array.isArray(src.handoffReceipt)) {
    const cleanHr = stripSensitiveFieldsDeep(src.handoffReceipt);
    out.handoffReceipt = {
      handoffId: String(cleanHr.handoffId ?? '').slice(0, 120),
      sourceHost: normalizeCanonicalHostIdSafe(cleanHr.sourceHost, 'antigravity'),
      status: VALID_HANDOFF_STATUSES.has(cleanHr.status) ? cleanHr.status : 'pending_intake',
      incorporatedAt: cleanHr.incorporatedAt ? String(cleanHr.incorporatedAt).slice(0, 64) : null,
      anchorDeliverablePath: cleanHr.anchorDeliverablePath ? String(cleanHr.anchorDeliverablePath).slice(0, 260) : null,
    };
  }
  if (src.workbenchCursor && typeof src.workbenchCursor === 'object' && !Array.isArray(src.workbenchCursor)) {
    const cleanWc = stripSensitiveFieldsDeep(src.workbenchCursor);
    out.workbenchCursor = {
      selectedFilePath: cleanWc.selectedFilePath ? String(cleanWc.selectedFilePath).slice(0, 260) : null,
      selectedSampleAnchor: cleanWc.selectedSampleAnchor ? String(cleanWc.selectedSampleAnchor).slice(0, 260) : null,
      rightPaneKind: VALID_RIGHT_PANE_KINDS.has(cleanWc.rightPaneKind) ? cleanWc.rightPaneKind : 'ag_grid',
    };
  }
  if (src.taskBoardCursor && typeof src.taskBoardCursor === 'object' && !Array.isArray(src.taskBoardCursor)) {
    const cleanTc = stripSensitiveFieldsDeep(src.taskBoardCursor);
    const rawDnd = cleanTc.dndWindow && typeof cleanTc.dndWindow === 'object' ? cleanTc.dndWindow : {};
    out.taskBoardCursor = {
      selectedTaskId: cleanTc.selectedTaskId ? String(cleanTc.selectedTaskId).slice(0, 120) : null,
      selectedSessionId: cleanTc.selectedSessionId ? String(cleanTc.selectedSessionId).slice(0, 120) : null,
      bottomDrawerExpanded: Boolean(cleanTc.bottomDrawerExpanded),
      overnightGateEnabled: Boolean(cleanTc.overnightGateEnabled),
      dndWindow: {
        start: typeof rawDnd.start === 'string' && /^\d{2}:\d{2}$/.test(rawDnd.start.trim()) ? rawDnd.start.trim() : '23:00',
        end: typeof rawDnd.end === 'string' && /^\d{2}:\d{2}$/.test(rawDnd.end.trim()) ? rawDnd.end.trim() : '07:30',
      },
    };
  }
  if (src.onboarding && typeof src.onboarding === 'object' && !Array.isArray(src.onboarding)) {
    const rawOnb = stripSensitiveFieldsDeep(src.onboarding);
    const rawStep = typeof rawOnb.currentStepId === 'string' ? rawOnb.currentStepId.trim() : '';
    const VALID_ONBOARDING_STEP_IDS = new Set([
      'step_env_and_skeleton',
      'step_dialogue',
      'step_design',
      'step_orchestration',
      'step_tests',
      'step_release_and_rail',
    ]);
    out.onboarding = {
      completed: Boolean(rawOnb.completed),
      dismissed: Boolean(rawOnb.dismissed),
      currentStepId: VALID_ONBOARDING_STEP_IDS.has(rawStep) ? rawStep : null,
    };
  }
  if (src.modelBindings && typeof src.modelBindings === 'object' && !Array.isArray(src.modelBindings)) {
    const rawMb = stripSensitiveFieldsDeep(src.modelBindings);
    const cleanSlot = slot => {
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) return null;
      const hostId = normalizeCanonicalHostIdSafe(slot.hostId, '');
      const modelId = typeof slot.modelId === 'string' && slot.modelId.trim()
        ? slot.modelId.trim().slice(0, 120)
        : null;
      if (!hostId && !modelId) return null;
      return { hostId: hostId || 'auto', modelId };
    };
    const nextBindings = {};
    for (const key of ['explore', 'exec', 'review']) {
      const cleaned = cleanSlot(rawMb[key]);
      if (cleaned) nextBindings[key] = cleaned;
    }
    if (Object.keys(nextBindings).length > 0) {
      out.modelBindings = nextBindings;
    }
  }
  return out;
}

function maskUiStringsDeep(value, extraSecrets = [], seen = new Set()) {
  if (typeof value === 'string') {
    return maskSensitiveLiterals(value, { extraSecrets });
  }
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map(item => maskUiStringsDeep(item, extraSecrets, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = maskUiStringsDeep(v, extraSecrets, seen);
  }
  return out;
}

/**
 * 序列化校验并强制剥离 sampleText / API Key / 令牌 / 明文口令，且递归通过 extraSecrets 脱敏全部字符串字段。
 */
export function sanitizeUiStateForDisk(rawState, rootDigestOrOptions = '', extraOpts = {}) {
  if (hasForbiddenKeysDeep(rawState)) {
    throw makeStoreError('UNSAFE_OBJECT_KEYS', 'ui-state 包含受保护的原型属性名，已拒绝写入。', 400);
  }
  const optObj = rootDigestOrOptions && typeof rootDigestOrOptions === 'object' && !Array.isArray(rootDigestOrOptions)
    ? rootDigestOrOptions
    : { rootDigest: rootDigestOrOptions, ...(extraOpts && typeof extraOpts === 'object' ? extraOpts : {}) };
  const rootDigest = optObj.rootDigest ?? '';
  const extraSecrets = Array.isArray(optObj.extraSecrets) ? optObj.extraSecrets : [];

  const src = rawState && typeof rawState === 'object' && !Array.isArray(rawState) ? rawState : {};
  const wizardBySlice = {};
  if (src.wizardBySlice && typeof src.wizardBySlice === 'object' && !Array.isArray(src.wizardBySlice)) {
    for (const [rawKey, rawSlice] of Object.entries(src.wizardBySlice)) {
      if (FORBIDDEN_KEYS.has(rawKey) || !rawSlice || typeof rawSlice !== 'object' || Array.isArray(rawSlice)) {
        continue;
      }
      const normId = normalizeSliceId(rawKey);
      const cleanedSlice = stripSensitiveFieldsDeep(rawSlice);
      wizardBySlice[normId] = createDefaultSliceState(normId, cleanedSlice);
    }
  }

  const rawOv = src.overviewCursor && typeof src.overviewCursor === 'object' ? src.overviewCursor : {};
  const rawDaily = src.dailyRunCursor && typeof src.dailyRunCursor === 'object' ? src.dailyRunCursor : {};
  const rawBatch = rawDaily.batchProgress && typeof rawDaily.batchProgress === 'object'
    ? rawDaily.batchProgress
    : {};

  const activeWizardSliceId = src.activeWizardSliceId
    ? normalizeSliceId(src.activeWizardSliceId)
    : null;

  const out = {
    schemaVersion: STUDIO_UI_STATE_SCHEMA_VERSION,
    rootDigest: String(rootDigest || src.rootDigest || ''),
    savedAt: new Date().toISOString(),
    triView: VALID_TRI_VIEWS.has(src.triView) ? src.triView : 'wizard',
    developerDetailsExpanded: Boolean(src.developerDetailsExpanded),
    consumerLockMode: VALID_CONSUMER_MODES.has(src.consumerLockMode)
      ? src.consumerLockMode
      : 'editable',
    securityTier: VALID_SECURITY_TIERS.has(src.securityTier) ? src.securityTier : 'public',
    ...(typeof src.activeClarifySessionId === 'string' && src.activeClarifySessionId.trim()
      ? { activeClarifySessionId: src.activeClarifySessionId.trim().slice(0, 120) }
      : {}),
    ...(src.pipelineNodeToggles && typeof src.pipelineNodeToggles === 'object' && !Array.isArray(src.pipelineNodeToggles)
      ? {
          pipelineNodeToggles: Object.fromEntries(
            Object.entries(src.pipelineNodeToggles)
              .filter(([k]) => /^[a-z][a-z0-9_-]{0,62}$/.test(k) && !FORBIDDEN_KEYS.has(k))
              .map(([k, v]) => [k, Boolean(v)]),
          ),
        }
      : {}),
    activeWizardSliceId,
    overviewCursor: {
      inspectedSliceId: rawOv.inspectedSliceId ? normalizeSliceId(rawOv.inspectedSliceId) : null,
      highlightedEdge: (
        rawOv.highlightedEdge
        && typeof rawOv.highlightedEdge === 'object'
        && rawOv.highlightedEdge.fromSliceId
        && rawOv.highlightedEdge.toSliceId
      )
        ? {
            fromSliceId: normalizeSliceId(rawOv.highlightedEdge.fromSliceId),
            toSliceId: normalizeSliceId(rawOv.highlightedEdge.toSliceId),
          }
        : null,
      devDetailsActiveTab: VALID_DEV_TABS.has(rawOv.devDetailsActiveTab)
        ? rawOv.devDetailsActiveTab
        : 'workbench',
    },
    dailyRunCursor: {
      activeRunSliceId: rawDaily.activeRunSliceId ? normalizeSliceId(rawDaily.activeRunSliceId) : null,
      activeBatchJobId: rawDaily.activeBatchJobId ? String(rawDaily.activeBatchJobId) : null,
      pinnedBatchReleaseId: rawDaily.pinnedBatchReleaseId ? String(rawDaily.pinnedBatchReleaseId) : null,
      ...(typeof rawDaily.subView === 'string' ? { subView: rawDaily.subView } : {}),
      ...(typeof rawDaily.signoffStatus === 'string' ? { signoffStatus: rawDaily.signoffStatus } : {}),
      ...(typeof rawDaily.signoffNote === 'string' ? { signoffNote: rawDaily.signoffNote } : {}),
      ...(Array.isArray(rawDaily.signoffLedger) ? { signoffLedger: stripSensitiveFieldsDeep(rawDaily.signoffLedger) } : {}),
      ...(typeof rawDaily.costModelerConfirmed === 'boolean' ? { costModelerConfirmed: rawDaily.costModelerConfirmed } : {}),
      batchProgress: {
        completed: Math.max(0, Number.parseInt(rawBatch.completed ?? 0, 10) || 0),
        total: Math.max(0, Number.parseInt(rawBatch.total ?? 0, 10) || 0),
        status: VALID_BATCH_STATUSES.has(rawBatch.status) ? rawBatch.status : 'idle',
      },
      selectedBundleId: rawDaily.selectedBundleId ? String(rawDaily.selectedBundleId) : null,
      selectedFindingId: rawDaily.selectedFindingId ? String(rawDaily.selectedFindingId) : null,
    },
    wizardBySlice,
  };
  const withV8 = sanitizeOptionalV8UiFields(src, out);
  return maskUiStringsDeep(withV8, extraSecrets);
}

/**
 * 将 v1 扁平态或旧版 exploratory-draft.json 迁移为 studio-ui-state@2。
 */
export function migrateUiStateV1ToV2(
  v1Payload,
  { rootDigest = '', currentReleaseSlices = {}, defaultTriView = null } = {},
) {
  const hasVerifiedRelease = Object.values(currentReleaseSlices || {}).some(
    entry => Boolean(entry?.verifiedReleaseId),
  );
  const resolvedTriView = VALID_TRI_VIEWS.has(defaultTriView)
    ? defaultTriView
    : (hasVerifiedRelease ? 'run' : 'wizard');

  const src = v1Payload && typeof v1Payload === 'object' && !Array.isArray(v1Payload) ? v1Payload : {};
  const sliceId = normalizeSliceId(src.sliceId || src.activeSliceId || 'primary-slice');
  const cleanedV1 = stripSensitiveFieldsDeep(src);

  const sliceState = createDefaultSliceState(sliceId, {
    displayName: cleanedV1.title || cleanedV1.distilled?.title || sliceId,
    focusStep: VALID_FOCUS_STEPS.has(cleanedV1.focusStep) ? cleanedV1.focusStep : 'chat',
    sessionId: cleanedV1.sessionId,
    chatInput: cleanedV1.chatInput || '',
    chatMessages: Array.isArray(cleanedV1.chatMessages) ? cleanedV1.chatMessages : [],
    distilled: cleanedV1.distilled ?? null,
    decisionCard: cleanedV1.decisionCard ?? null,
    decisionAnswers: cleanedV1.decisionAnswers ?? {},
    sampleSourceMeta: cleanedV1.sampleSourceMeta ?? null,
    verifiedReleaseId: currentReleaseSlices?.[sliceId]?.verifiedReleaseId ?? null,
  });

  const base = createEmptyUiState({
    rootDigest,
    triView: resolvedTriView,
    developerDetailsExpanded: false,
  });
  base.activeWizardSliceId = sliceId;
  base.overviewCursor.inspectedSliceId = sliceId;
  base.wizardBySlice[sliceId] = sliceState;
  return sanitizeUiStateForDisk(base, rootDigest);
}

/**
 * 读取仓外 ui-state.json；支持遗留 .skill-family-studio/exploratory-draft.json 只读导入与损坏/高版本原子备份降级恢复。
 */
async function readUiStateCore({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const pointer = await readCurrentReleasePointer({ workspaceRoot, homeDir, runtimeBaseDir });
  const hasVerifiedRelease = Object.values(pointer.slices || {}).some(s => Boolean(s?.verifiedReleaseId));
  const defaultTriView = hasVerifiedRelease ? 'run' : 'wizard';

  await assertSafePathWithinBase(layout.safeBaseBoundary, layout.uiStateFile);
  const st = await lstat(layout.uiStateFile).catch(err => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });

  if (st?.isSymbolicLink()) {
    throw makeStoreError(
      RUNTIME_STORE_ERROR_CODES.SYMLINK_FORBIDDEN,
      `ui-state.json 为符号链接，已拒绝读取：${layout.uiStateFile}`,
      400,
    );
  }

  if (!st) {
    // 尝试只读兼容导入历史遗留 .skill-family-studio/exploratory-draft.json（绝不修改受管仓）
    const legacyDraftPath = join(layout.rootReal, '.skill-family-studio', 'exploratory-draft.json');
    try {
      const legSt = await lstat(legacyDraftPath);
      if (legSt.isFile() && !legSt.isSymbolicLink()) {
        const legacyRaw = JSON.parse(await readFile(legacyDraftPath, 'utf8'));
        const migrated = migrateUiStateV1ToV2(legacyRaw, {
          rootDigest: layout.rootDigest,
          currentReleaseSlices: pointer.slices,
          defaultTriView,
        });
        await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, migrated);
        return { state: migrated, migratedFromLegacy: true, recoveredFromCorrupt: false, notice: null };
      }
    } catch {
      // 无遗留草稿或读取失败则走空白初始态
    }

    const empty = createEmptyUiState({
      rootDigest: layout.rootDigest,
      triView: defaultTriView,
    });
    return { state: empty, migratedFromLegacy: false, recoveredFromCorrupt: false, notice: null };
  }

  const rawText = await readFile(layout.uiStateFile, 'utf8');
  let parsed = null;
  let corruptReason = null;
  try {
    parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      corruptReason = 'invalid_top_level_type';
    } else if (hasForbiddenKeysDeep(parsed)) {
      corruptReason = 'forbidden_prototype_keys';
    } else if (typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > STUDIO_UI_STATE_SCHEMA_VERSION) {
      corruptReason = `unsupported_future_schema_${parsed.schemaVersion}`;
    } else if (parsed.rootDigest && parsed.rootDigest !== layout.rootDigest) {
      corruptReason = 'root_digest_mismatch';
    }
  } catch {
    corruptReason = 'invalid_json_syntax';
  }

  if (corruptReason) {
    const backupName = `ui-state.corrupt.${Date.now()}.bak`;
    const backupPath = join(layout.runtimeDir, backupName);
    await writeAtomicWithFsync(backupPath, rawText, { baseDir: layout.safeBaseBoundary });
    const recovered = createEmptyUiState({
      rootDigest: layout.rootDigest,
      triView: defaultTriView,
    });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(recovered, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return {
      state: recovered,
      recoveredFromCorrupt: true,
      corruptReason,
      backupPath,
      notice: '已安全恢复界面布局，原异常界面缓存已备份，线上已启用版本未受影响',
    };
  }

  if (parsed.schemaVersion === 1) {
    const migrated = migrateUiStateV1ToV2(parsed, {
      rootDigest: layout.rootDigest,
      currentReleaseSlices: pointer.slices,
      defaultTriView,
    });
    await writeUiState({ workspaceRoot, homeDir, runtimeBaseDir }, migrated);
    return { state: migrated, migratedFromV1: true, recoveredFromCorrupt: false, notice: null };
  }

  // 检查个别切片是否损坏：若是，隔离重置该损坏切片并保留完好切片
  let sliceCorrupt = false;
  let backupPath = null;
  const cleanedSlices = {};
  if (parsed.wizardBySlice && typeof parsed.wizardBySlice === 'object' && !Array.isArray(parsed.wizardBySlice)) {
    for (const [k, v] of Object.entries(parsed.wizardBySlice)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        sliceCorrupt = true;
        continue;
      }
      const normId = normalizeSliceId(k);
      cleanedSlices[normId] = createDefaultSliceState(normId, stripSensitiveFieldsDeep(v));
    }
  } else if (parsed.wizardBySlice !== undefined) {
    sliceCorrupt = true;
  }

  if (sliceCorrupt) {
    const backupName = `ui-state.corrupt.${Date.now()}.bak`;
    backupPath = join(layout.runtimeDir, backupName);
    await writeAtomicWithFsync(backupPath, rawText, { baseDir: layout.safeBaseBoundary });
  }

  const normalized = sanitizeUiStateForDisk({ ...parsed, wizardBySlice: cleanedSlices }, layout.rootDigest);
  if (sliceCorrupt) {
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(normalized, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }
  return {
    state: normalized,
    recoveredFromCorrupt: sliceCorrupt,
    backupPath,
    notice: sliceCorrupt ? '已安全恢复界面布局，原异常界面缓存已备份，线上已启用版本未受影响' : null,
  };
}

export async function readUiState(options = {}) {
  const result = await readUiStateCore(options);
  if (!result || !result.state) return result;
  const locale = options?.locale ?? null;
  const hydrated = hydrateA2Metadata(result.state, locale);
  return hydrated === result.state ? result : { ...result, state: hydrated };
}

/**
 * 经按 rootDigest 分组的单写者互斥队列写入 studio-ui-state@2（自动剥离 sampleText 与密钥）。
 */
export async function writeUiState(
  { workspaceRoot = '.', homeDir = null, runtimeBaseDir = null } = {},
  nextState,
  options = {},
) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const bound = await loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ secretLiterals: [] }));
  const extraSecrets = [
    ...(Array.isArray(options?.extraSecrets) ? options.extraSecrets : []),
    ...(bound.secretLiterals || []),
  ];
  return enqueueForRoot(`ui:${layout.rootDigest}`, async () => {
    const cleanState = sanitizeUiStateForDisk(nextState, { rootDigest: layout.rootDigest, extraSecrets });
    await writeAtomicWithFsync(layout.uiStateFile, `${JSON.stringify(cleanState, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
    return cleanState;
  });
}

/**
 * 仅只读兼容导入遗留 <root>/.skill-family-studio/ 文件至仓外，原工作区字节零写入。
 */
export async function importLegacyWorkspaceStudioReadOnly({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const legacyDir = join(layout.rootReal, '.skill-family-studio');
  const imported = [];
  const mappings = [
    ['reviews.json', layout.reviewsFile],
    ['runtime-registry.json', layout.runtimeRegistryFile],
    ['workspace-projects.json', layout.workspaceProjectsFile],
  ];

  for (const [legacyName, destPath] of mappings) {
    const destExists = await lstat(destPath).then(() => true).catch(() => false);
    if (destExists) continue;
    const legacyPath = join(legacyDir, legacyName);
    try {
      const st = await lstat(legacyPath);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      const content = await readFile(legacyPath, 'utf8');
      JSON.parse(content);
      await writeAtomicWithFsync(destPath, content, { baseDir: layout.safeBaseBoundary });
      imported.push(legacyName);
    } catch {
      // 忽略缺失或无效遗留文件
    }
  }
  return { imported, legacyDirExists: await lstat(legacyDir).then(() => true).catch(() => false) };
}

// ─── 无符号链接原子版本指针与运行中跑批钉死版本 ───
