// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// Clean Shell 统一状态树、澄清维度元数据、CLI 宿主池与基础格式化工具

export function ensureCleanShellState(state) {
  if (!state._cleanShell) {
    state._cleanShell = {
      dialogue: {
        treeByRepo: {},
        treeLoadingByRepo: {},
        treeFilter: '',
        selectedPathByRepo: {},
        selectedFile: null,
        previewDismissedByRepo: {},
        previewAutoSelectedByRepo: {},
        previewByKey: {},
        previewLoadingKey: null,
        previewCollapsed: true,
        previewManualOpen: false,
        toolsExpanded: false,
        readinessExpanded: false,
        activeToolDrawer: null,
        handoffByRepo: {},
        handoffLoadingByRepo: {},
        sessionHydratedByRepo: {},
        sessionHydratingByRepo: {},
        activeSessionByRepo: {},
        clarifyDraftByRepo: {},
        clarifyEditsByRepo: {},
        clarifyErrorByRepo: {},
        clarifyBusyByRepo: {},
        distillBusy: false,
        distillTitle: '',
        sheetPreviewByPath: {},
        envRecheckBusy: false,
        credFormOpen: null,
        credProfileId: '',
        credBaseUrl: '',
        credModel: '',
        credLabel: '',
        credBindBusy: false,
        credBindError: null,
        credBindSuccess: null,
        credProbeBusy: false,
        credProbeMessage: null,
        redactionModal: null,
        blindEval: {
          casesByRepo: {},
          digestByRepo: {},
          loadingByRepo: {},
          sampleInput: '',
          title: '',
          verdict: 'block',
          isNumericRule: false,
          busy: false,
          error: null,
          lastRunByRepo: {},
        },
        thresholdModal: null,
        sheetGuard: {
          selectedPath: '',
          inspectRes: null,
          scanRes: null,
          surrogateRes: null,
          selectedSheets: [],
          loading: false,
          error: null,
        },
        turnsByRepo: {},
        composerText: '',
        streamingActive: false,
        activeRunId: null,
        activeSessionId: null,
        eventSource: null,
        mentionsOpen: false,
        mentionsItems: [],
        turnRenderers: new Map(),
      },
      requirements: {
        subView: 'ledger',
        dataByRepo: {},
        loadingByRepo: {},
        filterQuery: '',
        statusFilter: 'all',
        createFormOpen: false,
        draftForm: {
          title: '',
          quote: '',
          context: '',
          outcome: '',
          pendingQuestions: '',
          category: 'business',
          status: '',
          customId: '',
        },
        dedupResult: null,
        dedupLoading: false,
        createError: null,
        createReadOnlyHandoff: null,
        createSaving: false,
        editingDispositionId: null,
        dispositionValue: 'retained',
        dispositionStatus: '',
        dispositionReason: '',
        dispositionMergeTarget: '',
        dispositionSaving: false,
        highlightedReqId: null,
        expandedQuotes: new Set(),
        downstreamCreateOpen: false,
        downstreamForm: {
          type: 'feature',
          customId: '',
          title: '',
          status: 'active',
          summary: '',
          content: '',
          acceptanceCriteria: '',
          parentReqId: '',
          parentReqIds: [],
          featureId: '',
          decisionId: '',
          decisionIds: [],
          scenarioId: '',
          scenarioIds: [],
          designId: '',
          specIds: [],
          autoLinkDesign: false,
        },
        downstreamPreview: null,
        downstreamBusy: false,
        downstreamError: null,
        decomposeOpenReqId: null,
        decomposeDraftByReqId: {},
        decomposeBusyByReqId: {},
        statusSavingByReqId: {},
        statusValueByReqId: {},
      },
      tests: {
        statusByRepo: {},
        loadingByRepo: {},
        statusByKey: {},
        loadingByKey: {},
        needsStatusRefresh: false,
        activeJobId: null,
        runningMode: null,
        runningTestFile: null,
        consoleLogs: [],
        rawLogOpen: false,
        runStatus: 'idle',
        exitCode: null,
        durationMs: null,
        singleRunResults: {},
        sampleTrialOpen: false,
        trialRunning: false,
        trialError: null,
        stbOpen: false,
        eventSource: null,
      },
      orchestration: {
        subView: 'topology',
      },
      graph: {
        initBusy: false,
      },
      release: {
        preflight: null,
        preflightLoaded: false,
        returnSamplesByRepo: {},
        dryRunResult: null,
        dryRunBusy: false,
        lockRules: true,
        skillpackBusy: false,
        syncBusy: false,
        skillpackByRepo: {},
        selectedTrackByRepo: {},
        draftStartedSliceByRepo: {},
        draftBusy: false,
        draftError: null,
        draftEvalByRepo: {},
        lcByRepo: {},
        lcLoadingByRepo: {},
        feedbackImportOpen: false,
        feedbackReturnId: '',
        feedbackSampleId: '',
        feedbackTargetCat: '',
        feedbackReason: '',
        feedbackBusy: false,
      },
      webUsability: {
        statusByKey: {},
        loadingByKey: {},
        runningByKey: {},
        ackByRepo: {},
        prepareCmdAckDigestByRepo: {},
        disposeDraftByKey: {},
        skipDraftByKey: {},
        errorByRepo: {},
      },
    };
  }
  const cs = state._cleanShell;
  cs.webUsability ??= {
    statusByKey: {},
    loadingByKey: {},
    runningByKey: {},
    ackByRepo: {},
    prepareCmdAckDigestByRepo: {},
    disposeDraftByKey: {},
    skipDraftByKey: {},
    errorByRepo: {},
  };
  cs.dialogue.sessionHydratedByRepo ??= {};
  cs.dialogue.sessionHydratingByRepo ??= {};
  cs.dialogue.activeSessionByRepo ??= {};
  cs.dialogue.clarifyDraftByRepo ??= {};
  cs.dialogue.clarifyEditsByRepo ??= {};
  cs.dialogue.clarifyErrorByRepo ??= {};
  cs.dialogue.clarifyBusyByRepo ??= {};
  cs.dialogue.sheetPreviewByPath ??= {};
  cs.dialogue.previewDismissedByRepo ??= {};
  cs.dialogue.previewAutoSelectedByRepo ??= {};
  cs.dialogue.previewManualOpen ??= false;
  cs.dialogue.toolsExpanded ??= false;
  cs.dialogue.readinessExpanded ??= false;
  cs.dialogue.treePrefixGroupOpenByRepo ??= {};
  if (!('selectedFile' in cs.dialogue)) cs.dialogue.selectedFile = null;
  if (!(cs.requirements.expandedQuotes instanceof Set)) {
    cs.requirements.expandedQuotes = new Set(Array.isArray(cs.requirements.expandedQuotes) ? cs.requirements.expandedQuotes : []);
  }
  cs.dialogue.blindEval ??= {
    casesByRepo: {},
    digestByRepo: {},
    loadingByRepo: {},
    sampleInput: '',
    title: '',
    verdict: 'block',
    isNumericRule: false,
    busy: false,
    error: null,
    lastRunByRepo: {},
  };
  cs.tests.statusByKey ??= {};
  cs.tests.loadingByKey ??= {};
  cs.tests.e2eFilterQuery ??= '';
  cs.tests.rawLogOpen ??= false;
  cs.graph ??= { initBusy: false };
  cs.release.skillpackByRepo ??= {};
  cs.release.selectedTrackByRepo ??= {};
  cs.release.draftStartedSliceByRepo ??= {};
  cs.release.draftEvalByRepo ??= {};
  cs.release.lcByRepo ??= {};
  cs.release.lcLoadingByRepo ??= {};
  return cs;
}

export function getReleaseSkillpackState(relState, repoId, { defaultPackId = '', defaultVersion = '1.0.0' } = {}) {
  const target = relState && typeof relState === 'object' ? relState : {};
  target.skillpackByRepo ??= {};
  const key = String(repoId || '__primary__');
  if (!target.skillpackByRepo[key]) {
    target.skillpackByRepo[key] = {
      packId: defaultPackId,
      packVersion: defaultVersion,
      packVersionUserEdited: false,
      skillpackResult: null,
      syncResult: null,
    };
  }
  const entry = target.skillpackByRepo[key];
  if (!entry.packId && defaultPackId) {
    entry.packId = defaultPackId;
  }
  if (!entry.packVersionUserEdited && (!entry.packVersion || entry.packVersion === '1.0.0') && defaultVersion) {
    entry.packVersion = defaultVersion;
  }
  return entry;
}

export const CLARIFY_DIM_META = Object.freeze([
  { id: 'C1', legacyId: 'D1', title: '工具定位与范围', desc: '做什么、输入什么与产出什么' },
  { id: 'C2', legacyId: 'D2', title: '参考资料与依据', desc: '制度文件、业务样例或人工确认出处' },
  { id: 'C3', legacyId: 'D3', title: '完成标准与收益', desc: '受益对象、省工范围与业务价值' },
  { id: 'C4', legacyId: 'D4', title: '操作步骤与红线', desc: '关键处理步骤、例外处置与错例拦截验收' },
]);

export const CLARIFY_DIM_META_ENGINEERING = Object.freeze([
  { id: 'C1', legacyId: 'D1', title: '项目目标与核心场景', desc: '要解决的工程问题、核心入口与输入输出' },
  { id: 'C2', legacyId: 'D2', title: '架构约束与数据事实', desc: '既有代码边界、接口契约与技术约束依据' },
  { id: 'C3', legacyId: 'D3', title: '交付范围与非目标', desc: '本轮功能范围、受益角色与明确不做边界' },
  { id: 'C4', legacyId: 'D4', title: '验收标准与质量门禁', desc: '端到端验收条件、异常边界与自动化校验' },
]);

export function getClarifyDimMetaForProfile(profileContext = null) {
  if (profileContext && profileContext.hasSkillFamilyPack === false) {
    return CLARIFY_DIM_META_ENGINEERING;
  }
  return CLARIFY_DIM_META;
}

export function readClarifyDimensionEntry(dimsObj, meta) {
  if (!dimsObj || typeof dimsObj !== 'object') return null;
  return dimsObj[meta.id] || dimsObj[meta.legacyId] || null;
}

export function normalizeClarifyDimKey(rawId) {
  const s = String(rawId || '').trim().toUpperCase();
  if (s === 'D1' || s === 'C1') return 'C1';
  if (s === 'D2' || s === 'C2') return 'C2';
  if (s === 'D3' || s === 'C3') return 'C3';
  if (s === 'D4' || s === 'C4') return 'C4';
  return null;
}

export const SUPPORTED_CLI_POOL = Object.freeze([
  { id: 'antigravity', short: 'Antigravity', installHint: '安装 Antigravity 命令行工具 (agy) 并完成登录' },
  { id: 'claude-code', short: 'Claude Code', installHint: '安装 Claude Code 命令行工具并执行 claude login 完成登录' },
  { id: 'codex', short: 'Codex', installHint: '安装 Codex 命令行工具并执行 codex login 完成登录' },
  { id: 'kimi-code', short: 'Kimi Code', installHint: '安装 Kimi Code 命令行工具并完成终端登录' },
  { id: 'deepseek-harness', short: 'DeepSeek 助手', installHint: '安装 DeepSeek (dsh) 命令行工具并配置本地凭据' },
]);

export function formatStudioHostLabel(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动选择';
  if (clean.includes('antigravity') || clean === 'agy') return 'Antigravity';
  if (clean.includes('claude')) return 'Claude Code';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('kimi')) return 'Kimi Code';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DeepSeek 助手';
  return String(hostId);
}

export function extractNumbersAndComparators(text) {
  const matches = String(text || '').match(/(?:>=|<=|>|<|≥|≤|不超过|不少于|大于|小于|至少|至多)?\s*\d+(?:\.\d+)?%?/g) || [];
  return [...new Set(matches.map(m => m.replace(/\s+/g, '')).filter(Boolean))];
}

export function normalizeCleanSliceId(raw = '') {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'primary-slice';
}

export function extractErrorCodeAndStatus(err) {
  const status = Number(err?.status ?? err?.statusCode ?? err?.payload?.statusCode ?? 0) || 0;
  const code = String(err?.code || err?.payload?.code || '');
  return { status, code };
}

export function formatHumanDurationMs(rawMs) {
  const ms = Number(rawMs);
  if (!Number.isFinite(ms) || ms <= 0) return '0.1 秒';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} 毫秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export function summarizeShortCriterionTitle(rawText, maxLen = 36) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '行为验收准则';
  const firstClause = clean.split(/[。；;\n]/)[0].trim() || clean;
  if (firstClause.length <= maxLen) return firstClause;
  return `${firstClause.slice(0, maxLen)}…`;
}
