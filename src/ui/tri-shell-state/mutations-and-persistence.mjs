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
// 双游标视图切换、形态无损转换、草稿放弃、状态脱敏序列化与防抖持久化。

import { t } from '../../i18n.mjs';
import { DENSITY_MODES, TRI_VIEWS } from './density-and-vocab.mjs';
import {
  ARTIFACT_KINDS,
  TRANSIENT_OR_SECRET_ROOT_FIELDS,
  TRANSIENT_OR_SECRET_SLICE_FIELDS,
  getArtifactKindLabel,
  normalizeLegacyDevTab,
  normalizeOnboardingState,
  normalizeSliceId,
} from './schema-and-fidelity.mjs';
import { createDefaultSliceState } from './slice-and-screen-state.mjs';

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
    return { ok: false, error: t('common.current_place_readonly_lock_mode_forbid_switch') };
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
        text: t('common.getartifactkindlabel_prevkind_lossless_switch_getartifactkindlabel_nextkind_note_skill_dir', { get_artifact_kind_label: getArtifactKindLabel(prevKind), get_artifact_kind_label_2: getArtifactKindLabel(nextKind) }),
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
    return { ok: false, error: t('common.current_place_readonly_lock_mode_forbid_discard_modify') };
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
