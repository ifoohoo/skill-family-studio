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

export {
  CLARIFY_DIM_META,
  CLARIFY_DIM_META_ENGINEERING,
  SUPPORTED_CLI_POOL,
  createRepoMap,
  deleteRepoSlot,
  ensureCleanShellState,
  extractErrorCodeAndStatus,
  extractNumbersAndComparators,
  formatHumanDurationMs,
  formatStudioHostLabel,
  getClarifyDimMetaForProfile,
  getOrCreateRepoSlot,
  getRepoSlot,
  invalidateRepoRequirementsCache,
  isForbiddenRepoKey,
  normalizeClarifyDimKey,
  normalizeCleanSliceId,
  normalizeSafeRepoKey,
  readClarifyDimensionEntry,
  setRepoSlot,
  summarizeShortCriterionTitle,
} from './state-tree-core.mjs';

export {
  bucketTreeCategoryItemsBySharedPrefix,
  buildRepoMentionCandidates,
  formatTreeBaseName,
  insertTokenIntoComposer,
  normalizeTreeEntries,
  pickDefaultPreviewPath,
  readDialogueTreePref,
  resolveReqTargetDisplay,
  writeDialogueTreePref,
} from './state-tree-repo-tree.mjs';

export {
  applyAuthoritativeTurnSnapshot,
  buildInlineUiPackBar,
  getRequiredUiPackForPreview,
  hydrateSessionTurnsFromPayload,
  isAssistantTurnMissingRealText,
  resolveEnvData,
  syncEnvDataOverride,
} from './state-tree-session-packs.mjs';

// 需求总数单一事实源：左栏项目徽章与中央需求台账共用同一份已加载台账条目数
export function resolveRequirementsLedgerTotal(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (Array.isArray(payload.requirements)) return payload.requirements.length;
  if (Array.isArray(payload.items)) return payload.items.length;
  return null;
}

export function syncRepoRequirementCountFromPayload(state, repoId, payload) {
  const total = resolveRequirementsLedgerTotal(payload);
  if (!state || !repoId || total === null) return null;
  const repos = Array.isArray(state.repos) ? state.repos : [];
  const idx = repos.findIndex(repo => repo && repo.id === repoId);
  if (idx >= 0 && Number(repos[idx].requirementCount || 0) !== total) {
    repos[idx] = { ...repos[idx], requirementCount: total };
  }
  return total;
}

export function resolveRepoSidebarRequirementCount(state, repo) {
  const cached = state?._cleanShell?.requirements?.dataByRepo?.[repo?.id];
  const ledgerTotal = resolveRequirementsLedgerTotal(cached);
  if (ledgerTotal !== null) return ledgerTotal;
  return Math.max(0, Number(repo?.requirementCount || 0));
}

// 手册目录滚动高亮：始终绑定真实内部滚动容器，滚底时同步末尾章节
export function resolveGuideScrollHost(doc) {
  if (!doc) return null;
  const candidates = [];
  const push = el => { if (el && !candidates.includes(el)) candidates.push(el); };
  if (typeof doc.getElementById === 'function') {
    push(doc.getElementById('st-main-canvas'));
    push(doc.getElementById('st-panel-guide'));
    push(doc.getElementById('cleanShellHost'));
  }
  if (typeof doc.querySelector === 'function') {
    push(doc.querySelector('.clean-main-stage'));
    push(doc.querySelector('.st-guide-shell'));
  }
  const overflowYOf = el => {
    try {
      const style = typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(el) : null;
      return style?.overflowY || el?.style?.overflowY || '';
    } catch {
      return el?.style?.overflowY || '';
    }
  };
  const isScrollCss = el => ['auto', 'scroll', 'overlay'].includes(overflowYOf(el));
  const isOverflowing = el => Number(el?.scrollHeight || 0) > Number(el?.clientHeight || 0) + 4;
  return candidates.find(isScrollCss) || candidates.find(isOverflowing) || candidates[0] || null;
}

export function bindGuideTocScrollSpy({ doc, sections, buttons, getProbeOffset = () => 60 }) {
  const host = resolveGuideScrollHost(doc);
  if (!host || typeof host.addEventListener !== 'function') {
    return { sync: () => -1, destroy: () => {} };
  }
  const applyActive = activeIdx => {
    if (activeIdx < 0) return;
    buttons.forEach((btn, idx) => {
      const on = idx === activeIdx;
      btn?.classList?.toggle?.('is-active', on);
      if (on) btn?.setAttribute?.('aria-current', 'true');
      else btn?.removeAttribute?.('aria-current');
    });
  };
  const sync = () => {
    const scrollTop = Number(host.scrollTop || 0);
    const scrollHeight = Number(host.scrollHeight || 0);
    const clientHeight = Number(host.clientHeight || 0);
    const atBottom = scrollHeight > 0 && scrollTop + clientHeight >= scrollHeight - 2;
    const hostTop = typeof host.getBoundingClientRect === 'function'
      ? Number(host.getBoundingClientRect().top || 0)
      : 0;
    const probeY = hostTop + (Number(getProbeOffset()) || 0);
    let activeIdx = -1;
    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i];
      if (!sec || sec.hidden || typeof sec.getBoundingClientRect !== 'function') continue;
      const top = Number(sec.getBoundingClientRect().top || 0);
      if (top <= probeY + 8) activeIdx = i;
    }
    if (atBottom) {
      for (let i = sections.length - 1; i >= 0; i -= 1) {
        if (sections[i] && !sections[i].hidden) { activeIdx = i; break; }
      }
    }
    if (activeIdx < 0) {
      const firstVisible = sections.findIndex(sec => sec && !sec.hidden);
      if (firstVisible >= 0) activeIdx = firstVisible;
    }
    applyActive(activeIdx);
    return activeIdx;
  };
  host.addEventListener('scroll', sync, { passive: true });
  return {
    sync,
    destroy: () => {
      host.removeEventListener?.('scroll', sync);
    },
  };
}
