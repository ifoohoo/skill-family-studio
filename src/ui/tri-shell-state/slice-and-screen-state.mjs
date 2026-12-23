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
// 三态视图路由解析、单切片默认状态、全局导航状态构造与演示预设。

import { t } from '../../i18n.mjs';
import { resolveInitialDensityState } from './density-and-vocab.mjs';
import {
  ARTIFACT_KINDS,
  DEFAULT_PIPELINE_NODES,
  LEGACY_OVERVIEW_TABS,
  LEGACY_WIZARD_TABS,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
} from './schema-and-fidelity.mjs';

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

/**
 * 创建单切片完整向导状态，保留所有双游标隔离所需字段。
 */
export function createDefaultSliceState(overrides = {}) {
  const sliceId = normalizeSliceId(overrides.sliceId || overrides.displayName || 'primary-slice');
  const now = new Date().toISOString();
  return {
    sliceId,
    displayName: overrides.displayName || t('common.rule_module'),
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
          draft: { status: 'pending', note: t('common.pending_start') },
          deterministic: { status: 'pending', note: t('common.verify_ui_3901') },
          review: { status: 'pending', note: t('common.pending_review_ui_3902'), reworking: false },
          ready: { status: 'pending', note: t('common.pending') },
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
            title: t('common.boundary_tests_1_waiver_condition_batch_expense_single_approval_screenshot'),
            note: t('common.batch_waiver_boundary_check'),
            isSimulatedNegative: false,
            humanExpectedVerdict: null,
            lastActualVerdict: 'allow',
            baselinePassed: true,
          },
          {
            caseId: 'case-02',
            title: t('common.boundary_tests_2_taxi_none_e_invoice_itinerary'),
            note: t('common.intercept_check'),
            isSimulatedNegative: true,
            humanExpectedVerdict: null,
            lastActualVerdict: 'block',
            baselinePassed: false,
          },
          {
            caseId: 'case-03',
            title: t('common.boundary_tests_3_flight_change_fee_confirm'),
            note: t('common.change_boundary_check'),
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
    : [createDefaultSliceState({ sliceId: 'primary-slice', displayName: envState?.activeProjectName || t('common.rule_module') })];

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
      signoffStatus: t('common.pending_review_ui_3330'),
      signoffNote: '',
      signoffLedger: [],
    },
    wizardBySlice,
  };
}

/**
 * 供原型或无后端演示模式快速初始化 4/6 切片多路径场景。
 */
export function createDemoMultiSlicePreset(count = 6) {
  const templates = [
    {
      sliceId: 'slice-1-expense',
      orderIndex: 1,
      displayName: t('common.travel_expense_single_assistant'),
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
      displayName: t('common.text_ui_5324'),
      artifactKind: 'skill_assistant',
      dependsOnSliceIds: ['slice-1-expense'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'decision',
      runStatus: 'paused',
      draftDirty: true,
      pauseSupplementDraft: t('common.supplement_note_1_2'),
      lastCheckpointCard: {
        stageId: 'reverse_and_contract',
        capturedAt: '2026-12-01T00:00:00.000Z',
        summary: t('common.keep_checkpoint_standard'),
      },
    },
    {
      sliceId: 'slice-3-booking',
      orderIndex: 3,
      displayName: t('common.meeting_webapp'),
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
      displayName: t('common.process'),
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
      displayName: t('common.reconcile_single_check_assistant'),
      artifactKind: 'skill_assistant',
      dependsOnSliceIds: ['slice-4-process'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'chat',
      runStatus: 'idle',
    },
    {
      sliceId: 'slice-6-archive',
      orderIndex: 6,
      displayName: t('common.archive_ledger_export'),
      artifactKind: 'internal_webapp',
      dependsOnSliceIds: ['slice-5-vendor'],
      verifiedReleaseId: 'v1.0',
      focusStep: 'activate',
      runStatus: 'idle',
    },
  ];
  return templates.slice(0, count).map(t => createDefaultSliceState(t));
}
