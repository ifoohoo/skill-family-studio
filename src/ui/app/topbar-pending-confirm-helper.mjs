// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 顶栏待确认修订目标阶段文案与即时缓存清零同步 helper（从 topbar-repos-topbar.mjs 独立拆出以严守 800 行上限）。

import { t } from '../../i18n.mjs';

const STAGE_CIRCLED_NUM = Object.freeze({ 1: '①', 2: '②', 3: '③', 4: '④', 5: '⑤' });

export function getGoStageCtaLabel(targetStageNum) {
  switch (Number(targetStageNum)) {
    case 2: return t('shell.go_stage_2');
    case 3: return t('shell.go_stage_3');
    case 4: return t('shell.go_stage_4');
    case 5: return t('shell.go_stage_5');
    default: return t('shell.go_stage_1');
  }
}

export function getPendingConfirmDetailText(targetStageNum) {
  const n = Number(targetStageNum);
  const numGlyph = STAGE_CIRCLED_NUM[n >= 1 && n <= 5 ? n : 1];
  return t('shell.current_repo_agent_revision_human_confirm_go_stage_num', { stage_num: numGlyph });
}

export function syncLifecyclePendingConfirmCaches(stateObj, repoId, detail = {}) {
  if (!stateObj || typeof stateObj !== 'object') return false;
  const hasExplicitItems = Array.isArray(detail?.pendingConfirmItems);
  const nextItems = hasExplicitItems ? [...detail.pendingConfirmItems] : null;
  const nextCount = nextItems !== null
    ? nextItems.length
    : (Number.isFinite(Number(detail?.pendingConfirmCount)) ? Math.max(0, Number(detail.pendingConfirmCount)) : null);
  const applyToLp = lp => {
    if (!lp || typeof lp !== 'object') return false;
    let touched = false;
    if (nextItems !== null) {
      lp.pendingConfirmItems = nextItems;
      touched = true;
    }
    if (lp.threeTruthGate && typeof lp.threeTruthGate === 'object' && nextCount !== null) {
      lp.threeTruthGate.pendingConfirmCount = nextCount;
      touched = true;
    } else if (!lp.threeTruthGate && nextCount !== null) {
      lp.threeTruthGate = { pendingConfirmCount: nextCount };
      touched = true;
    }
    return touched;
  };
  let changed = false;
  if (applyToLp(stateObj.lifecycleProgress)) changed = true;
  if (applyToLp(stateObj.snap?.lifecycleProgress)) changed = true;
  const rid = String(repoId || stateObj.repoId || '').trim();
  if (rid && stateObj.lifecycleByRepo?.[rid]) {
    if (applyToLp(stateObj.lifecycleByRepo[rid])) changed = true;
  }
  if (stateObj.realOrchestration && nextItems !== null) {
    stateObj.realOrchestration.pendingConfirmItems = nextItems;
    changed = true;
  }
  return changed;
}
