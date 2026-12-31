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

import { t } from '../../i18n.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { mountSanitizedMarkdown } from '../rich-content-sanitized-mount.mjs';

export function isFrontendReviewDecisionStale(dec, itemMeta) {
  if (!dec || dec.status !== 'approved') return false;
  const meta = itemMeta && typeof itemMeta === 'object' ? itemMeta : null;
  const decHash = typeof dec.contentSha256 === 'string' && dec.contentSha256.trim() ? dec.contentSha256.trim() : '';
  const itemHash = typeof meta?.contentSha256 === 'string' && meta.contentSha256.trim() ? meta.contentSha256.trim() : '';
  if (decHash && itemHash) return decHash !== itemHash;
  if (decHash || meta?.reviewScope === 'baseline') return false;
  if (meta?.hasGit === true) {
    if (typeof dec.updatedAt === 'string' && dec.updatedAt.trim().length > 0) {
      return Boolean(meta.isDirty || meta.isCommittedUnmerged);
    }
    return false;
  }
  if (meta?.hasGit === false) {
    const decUpdatedMs = Date.parse(dec.updatedAt || '');
    const mtimeMs = Number(meta?.mtimeMs);
    return Number.isFinite(decUpdatedMs) && decUpdatedMs > 0
      && Number.isFinite(mtimeMs) && mtimeMs > decUpdatedMs + 1000;
  }
  return false;
}

function hasValidReceiptForGate(item, strictIndependent = false) {
  const rev = item?.independentReview;
  if (!rev || typeof rev !== 'object' || rev.isPassing === false) return false;
  const statusToken = String(rev.status || '').trim().toLowerCase();
  const hashStatusToken = String(rev.hashStatus || '').trim().toLowerCase();
  const hashMatched = (statusToken === 'matched' || (!statusToken && hashStatusToken === 'matched'))
    && (!hashStatusToken || hashStatusToken === 'matched');
  if (!hashMatched || String(rev.verdict || '').trim().toUpperCase() !== 'PASS') return false;
  if (String(rev.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
  return strictIndependent ? rev.independent === true : rev.independent !== false;
}

function resolveFrontendRepoTier(state, snap, curRepoId) {
  const repoRec = Array.isArray(state?.repos)
    ? state.repos.find(r => r && r.id === curRepoId)
    : null;
  const raw = repoRec?.repoTier
    || repoRec?.tier
    || repoRec?.reviewSummary?.repoTier
    || repoRec?.foundationAlignment?.repoTier
    || snap?.reviewSummary?.repoTier
    || state?.lifecycleByRepo?.[curRepoId]?.reviewSummary?.repoTier
    || '';
  return String(raw).trim().toLowerCase();
}

export function computeActiveReviewGateState(state, snap, repoId = null) {
  const curRepoId = repoId || state?.repoId || snap?.repoId || '';
  const prefix = curRepoId ? `repo:${curRepoId}:` : '';
  const isSupportTier = resolveFrontendRepoTier(state, snap, curRepoId) === 'support';
  const allItems = Array.isArray(snap?.reviewItems) ? snap.reviewItems : [];
  let activeTotal = 0, activeApproved = 0, activeDeferred = 0, activePending = 0, activeReviewing = 0;
  let changesCount = 0, missingIndependentReceiptCount = 0, approvedButMissingReceiptCount = 0;
  let humanApproved = 0, humanChanges = 0, humanDeferred = 0, baselineTotal = 0, referenceTotal = 0;
  const missingIndependentReceiptPathSet = new Set(), missingIndependentReceiptKeySet = new Set();

  const flatAnns = Array.isArray(state?.annotations)
    ? state.annotations
    : (state?.annotations instanceof Map
        ? [...state.annotations.values()].flat()
        : Object.values(state?.annotations || {}).flat());
  const unresolvedAnnsByTarget = new Map();
  let unresolvedAnnotations = 0;
  for (const a of flatAnns) {
    if (!a || a.resolved) continue;
    const targetKey = String(a.target || '');
    if (prefix && targetKey.startsWith('repo:') && !targetKey.startsWith(prefix)) continue;
    unresolvedAnnotations += 1;
    unresolvedAnnsByTarget.set(targetKey, (unresolvedAnnsByTarget.get(targetKey) || 0) + 1);
  }

  const resolveEff = (rawTarget, item = null) => {
    const qk = prefix && rawTarget && !rawTarget.startsWith('repo:') ? `${prefix}${rawTarget}` : rawTarget;
    const dec = state?.decisions?.[qk] || state?.decisions?.[rawTarget] || null;
    let exp = dec?.status || 'pending';
    if (isFrontendReviewDecisionStale(dec, item)) exp = 'pending';
    if (exp === 'approved' || exp === 'changes_requested' || exp === 'deferred') return exp;
    if ((unresolvedAnnsByTarget.get(qk) || 0) > 0 || (unresolvedAnnsByTarget.get(rawTarget) || 0) > 0) return 'reviewing';
    return exp === 'reviewing' ? 'reviewing' : 'pending';
  };

  for (const it of allItems) {
    if (!it || typeof it !== 'object') continue;
    if (it.isMachineContract || it.reviewScope === 'reference' || it.isTestSpec) {
      referenceTotal += 1;
      continue;
    }
    const rawTarget = String(it.target || it.uid || '').trim();
    const eff = resolveEff(rawTarget, it);
    if (it.reviewScope === 'baseline') {
      baselineTotal += 1;
      if (eff === 'changes_requested') changesCount += 1;
      else if (eff === 'reviewing') activeReviewing += 1;
      continue;
    }
    activeTotal += 1;
    if (eff === 'approved') humanApproved += 1;
    else if (eff === 'changes_requested') humanChanges += 1;
    else if (eff === 'deferred') humanDeferred += 1;
    if (isSupportTier) {
      const hasStrictPass = hasValidReceiptForGate(it, true);
      if (!hasStrictPass) {
        const relPath = String(it.path || it.relPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
        if (relPath) missingIndependentReceiptPathSet.add(relPath);
        missingIndependentReceiptKeySet.add(relPath ? `path:${relPath}` : `uid:${rawTarget || activeTotal}`);
      }
      if (eff === 'changes_requested') changesCount += 1;
      else if (eff === 'approved') {
        if (hasStrictPass) activeApproved += 1;
        else approvedButMissingReceiptCount += 1;
      } else if (eff === 'deferred') activeDeferred += 1;
      else if (eff === 'reviewing') activeReviewing += 1;
      else activePending += 1;
    } else {
      const hasMatchedPassReceipt = hasValidReceiptForGate(it, false);
      if (eff === 'changes_requested') changesCount += 1;
      else if (eff === 'approved' || (eff === 'pending' && hasMatchedPassReceipt)) activeApproved += 1;
      else if (eff === 'deferred') activeDeferred += 1;
      else if (eff === 'reviewing') activeReviewing += 1;
      else activePending += 1;
    }
  }

  missingIndependentReceiptCount = missingIndependentReceiptKeySet.size;
  const humanDecided = humanApproved + humanChanges + humanDeferred;
  const humanPending = Math.max(0, activeTotal - humanDecided);
  const humanUnapproved = Math.max(0, activeTotal - humanApproved);
  const blockingCount = activePending + activeReviewing + changesCount + activeDeferred + approvedButMissingReceiptCount;
  const blocked = blockingCount > 0 || unresolvedAnnotations > 0;
  return {
    blocked,
    blockingCount,
    activeTotal,
    activeApproved,
    activeDeferred,
    activePending,
    activeReviewing,
    changesCount,
    humanApproved,
    humanUnapproved,
    humanDecided,
    humanPending,
    missingIndependentReceiptCount,
    missingIndependentReceiptPaths: [...missingIndependentReceiptPathSet].sort(),
    unresolvedAnnotations,
    baselineTotal,
    referenceTotal,
  };
}

export function renderReviewGateBlockerBanner(doc, reviewGate, { onGoReview = null } = {}) {
  if (!reviewGate?.blocked) return null;
  const { mk, testBtn } = createDom(doc);
  const banner = mk('div', null, 'st-notice-banner is-warn st-graph-controls');
  banner.setAttribute('role', 'alert');
  banner.setAttribute('data-testid', 'stage-review-gate-blocker');
  const otherBlocking = typeof reviewGate.humanUnapproved === 'number'
    ? Math.max(0, reviewGate.humanUnapproved)
    : (typeof reviewGate.humanApproved === 'number' && typeof reviewGate.activeTotal === 'number'
      ? Math.max(0, Number(reviewGate.activeTotal || 0) - Number(reviewGate.humanApproved || 0))
      : Math.max(0, (reviewGate.blockingCount || 0) - (reviewGate.missingIndependentReceiptCount || 0)));
  const parts = [];
  if ((reviewGate.missingIndependentReceiptCount || 0) > 0) {
    parts.push(t('common.missing_reviewgate_missingindependentreceiptcount_docs_heterogeneous_independent_review_receipt', { missing_independent_receipt_count: reviewGate.missingIndependentReceiptCount }));
  }
  if (otherBlocking > 0) {
    parts.push(t('common.current_otherblocking_docs_proposal_doc_done_review_signoff', { other_blocking: otherBlocking }));
  }
  if ((reviewGate.unresolvedAnnotations || 0) > 0) {
    parts.push(t('common.reviewgate_unresolvedannotations_entry_unresolved_review_annotation', { unresolved_annotations: reviewGate.unresolvedAnnotations }));
  }
  const countTxt = parts.join('；') || t('common.current_proposal_doc_not_yet_done_review_signoff');
  banner.append(
    mk('span', t('common.pre_review_gate_blocked_counttxt_done_review_signoff_enter_next', { count_txt: countTxt })),
    renderReviewTallyStrip(doc, reviewGate),
  );
  if (typeof onGoReview === 'function') {
    banner.append(
      testBtn(t('common.go_stage_review'), 'stage-review-gate-goto-review-btn', 'st-btn st-btn-xs', onGoReview),
    );
  }
  return banner;
}

export function renderReviewTallyStrip(doc, gate = {}) {
  const { mk } = createDom(doc);
  const strip = mk('div', null, 'st-review-tally');
  strip.setAttribute('role', 'group');
  strip.setAttribute('data-testid', 'review-tally-strip');
  const counts = {
    active: Number(gate?.activeTotal || 0),
    baselineReference: Number(gate?.baselineTotal || 0) + Number(gate?.referenceTotal || 0),
    humanPending: Number(gate?.humanPending ?? 0),
    missingReceipt: Number(gate?.missingIndependentReceiptCount || 0),
  };
  strip.dataset.tallyActive = String(counts.active);
  strip.dataset.tallyBaselineReference = String(counts.baselineReference);
  strip.dataset.tallyHumanPending = String(counts.humanPending);
  strip.dataset.tallyMissingReceipt = String(counts.missingReceipt);
  const pills = [
    ['active', t('shell.review_tally_active', { count: counts.active })],
    ['baseline_reference', t('shell.review_tally_baseline_reference', { count: counts.baselineReference })],
    ['human_pending', t('shell.review_tally_human_pending', { count: counts.humanPending })],
    ['missing_receipt', t('shell.review_tally_missing_receipt', { count: counts.missingReceipt })],
  ];
  for (const [key, label] of pills) {
    const pill = mk('span', label, `st-review-tally-pill is-${key}`);
    pill.dataset.tallyKind = key;
    strip.append(pill);
  }
  return strip;
}

export function renderStage2InlineSubTabs(doc, {
  activeTab = 'requirements',
  activeSubView = 'ledger',
  reviewDecided = 0,
  reviewTotal = 0,
  reviewBaselineTotal = 0,
  reviewReferenceTotal = 0,
  reviewHumanDecided = null,
  reviewHumanPending = null,
  reviewMissingIndependentReceiptCount = 0,
  onSwitchTab = null,
  onSwitchSubView = null,
} = {}) {
  const { mk } = createDom(doc);
  const curSub = activeSubView || 'ledger';
  const nav = mk('nav', null, 'st-stage2-inline-subtabs');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', t('common.proposal_design_view'));
  nav.setAttribute('data-testid', 'studio-stage2-inline-subtabs');

  const missingIndependent = Number(reviewMissingIndependentReceiptCount || 0);
  const humanDecided = reviewHumanDecided === null ? Number(reviewDecided || 0) : Number(reviewHumanDecided || 0);
  const humanPending = reviewHumanPending === null ? 0 : Number(reviewHumanPending || 0);
  let reviewSubLabel = t('common.per_doc_doc_review');
  if (missingIndependent > 0) {
    reviewSubLabel = humanPending > 0
      ? t('common.per_doc_doc_review_human_pending_missing_independent', {
          review_decided: humanDecided,
          review_total: Number(reviewTotal || 0),
          review_pending: humanPending,
          missing_independent_receipt_count: missingIndependent,
        })
      : t('common.per_doc_doc_review_human_missing_independent', {
          review_decided: humanDecided,
          review_total: Number(reviewTotal || 0),
          missing_independent_receipt_count: missingIndependent,
        });
  } else if (Number(reviewTotal) > 0) {
    reviewSubLabel = t('common.per_doc_doc_review_number_reviewdecided_0_number_reviewtotal', {
      review_decided: Number(reviewDecided || 0),
      review_total: Number(reviewTotal || 0),
    });
  }

  const tabDefs = [
    {
      cleanTab: 'requirements',
      subView: 'ledger',
      testId: 'req-subview-ledger',
      id: null,
      label: t('common.requirement_list'),
      active: activeTab === 'requirements' && curSub === 'ledger',
    },
    {
      cleanTab: 'requirements',
      subView: 'review',
      testId: 'req-subview-review',
      id: 'stage2TabReviewBtn',
      label: reviewSubLabel,
      active: activeTab === 'requirements' && curSub === 'review',
    },
    {
      cleanTab: 'requirements',
      subView: 'slices',
      testId: 'req-subview-slices',
      id: 'stage2TabSlicesBtn',
      label: t('common.progress'),
      active: activeTab === 'requirements' && curSub === 'slices',
    },
    {
      cleanTab: 'graph',
      subView: null,
      testId: 'module-tab-graph',
      id: null,
      label: t('common.artifact_graph'),
      active: activeTab === 'graph',
    },
  ];

  const activateDef = def => {
    if (!def) return;
    if (def.cleanTab === 'graph') {
      onSwitchTab?.('graph');
      return;
    }
    if (activeTab !== 'requirements') {
      onSwitchSubView?.(def.subView);
      onSwitchTab?.('requirements');
      return;
    }
    onSwitchSubView?.(def.subView);
  };

  const tabButtons = [];
  for (const def of tabDefs) {
    const btn = mk('button', def.label, `st-stage2-subtab${def.active ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-clean-tab', def.cleanTab);
    if (def.subView) btn.setAttribute('data-stage2-sub', def.subView);
    btn.setAttribute('data-testid', def.testId);
    if (def.id) btn.id = def.id;
    btn.setAttribute('aria-selected', String(Boolean(def.active)));
    btn.addEventListener('click', () => activateDef(def));
    nav.append(btn);
    tabButtons.push({ btn, def });
  }

  if (Number(reviewTotal) > 0 || Number(reviewBaselineTotal) > 0 || Number(reviewReferenceTotal) > 0 || Number(reviewHumanPending) > 0 || Number(reviewMissingIndependentReceiptCount) > 0) {
    nav.__stage2ReviewTallyStrip = renderReviewTallyStrip(doc, {
      activeTotal: Number(reviewTotal || 0),
      baselineTotal: Number(reviewBaselineTotal || 0),
      referenceTotal: Number(reviewReferenceTotal || 0),
      humanPending: Number(reviewHumanPending ?? 0),
      missingIndependentReceiptCount: Number(reviewMissingIndependentReceiptCount || 0),
    });
  }

  nav.addEventListener('keydown', ev => {
    if (ev?.key !== 'ArrowLeft' && ev?.key !== 'ArrowRight' && ev?.key !== 'Home' && ev?.key !== 'End') return;
    const visibleEntries = tabButtons.filter(
      ({ btn }) => !btn.hidden && btn.offsetParent !== null,
    );
    if (visibleEntries.length === 0) return;
    const activeEl = doc?.activeElement || ev?.target || null;
    const curIdx = visibleEntries.findIndex(({ btn }) => btn === activeEl);
    if (curIdx < 0) return;
    ev.preventDefault?.();
    let nextIdx = curIdx;
    if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % visibleEntries.length;
    else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + visibleEntries.length) % visibleEntries.length;
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = visibleEntries.length - 1;
    const nextEntry = visibleEntries[nextIdx];
    nextEntry?.btn?.focus?.();
    activateDef(nextEntry?.def);
    const liveBtn = nextEntry?.def?.testId
      ? doc?.querySelector?.(`.st-stage2-inline-subtabs [data-testid="${nextEntry.def.testId}"]`)
      : null;
    (liveBtn || nextEntry?.btn)?.focus?.();
  });

  return nav;
}

export function createDom(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', badgeOpts = {}) => createStatusBadgeNode(doc, text, tone, badgeOpts);
  const testBtn = (label, testId, cls, onClick, disabled = false) => {
    const b = mk('button', label, cls || 'st-btn');
    b.type = 'button';
    if (testId) b.setAttribute('data-testid', testId);
    b.disabled = Boolean(disabled);
    if (typeof onClick === 'function') b.addEventListener('click', onClick);
    return b;
  };
  return { mk, badge, testBtn };
}

/**
 * 统一绑定 `<details>` 展开/收起监听，严格比对状态变化防初始赋值或 DOM 恢复引发的 toggle 重渲染死循环。
 * 回调仅允许原地刷新局部 DOM 与写入状态，严禁在 toggle 内触发整页重挂。
 */
export function bindDetailsToggle(fold, { getOpen, setOpen, onOpen, onClose } = {}) {
  if (!fold) return null;
  let prevOpen = Boolean(typeof getOpen === 'function' ? getOpen() : fold.open);
  fold.open = prevOpen;
  if (prevOpen) onOpen?.({ initial: true, fold });
  const handleToggle = () => {
    const openNow = Boolean(fold.open);
    if (openNow === prevOpen) return;
    prevOpen = openNow;
    setOpen?.(openNow, { fold });
    if (openNow) onOpen?.({ initial: false, fold });
    else onClose?.({ initial: false, fold });
  };
  fold.addEventListener?.('toggle', handleToggle);
  return {
    syncOpen(nextOpen) {
      const target = Boolean(nextOpen);
      prevOpen = target;
      if (Boolean(fold.open) !== target) fold.open = target;
    },
    destroy() {
      fold.removeEventListener?.('toggle', handleToggle);
    },
  };
}

export function renderUserMessageBubble(doc, turn, text) {
  const { mk } = createDom(doc);
  const rawText = String(text || '');
  const isLong = rawText.length > 80 || rawText.split('\n').length > 4;
  const wrap = mk('div', null, 'st-user-msg-wrap');
  const body = mk('div', null, 'st-md-prose st-user-msg-body');
  mountSanitizedMarkdown(body, rawText, { doc });
  const syncCollapsed = () => {
    const collapsed = isLong && !Boolean(turn?._userBubbleExpanded);
    if (body.classList?.toggle) body.classList.toggle('is-collapsed', collapsed);
    else {
      const parts = new Set(String(body.className || '').split(/\s+/).filter(Boolean));
      if (collapsed) parts.add('is-collapsed');
      else parts.delete('is-collapsed');
      body.className = [...parts].join(' ');
    }
  };
  syncCollapsed();
  wrap.append(body);
  if (!isLong) return wrap;
  const toggleBtn = mk('button', turn?._userBubbleExpanded ? t('dialogue.collapse_full_text') : t('dialogue.expand_full_text'), 'st-btn st-btn-xs st-user-msg-toggle');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('data-testid', 'user-msg-toggle-btn');
  toggleBtn.setAttribute('aria-expanded', String(Boolean(turn?._userBubbleExpanded)));
  toggleBtn.addEventListener('click', () => {
    if (turn && typeof turn === 'object') turn._userBubbleExpanded = !turn._userBubbleExpanded;
    syncCollapsed();
    const expanded = Boolean(turn?._userBubbleExpanded);
    toggleBtn.textContent = expanded ? t('dialogue.collapse_full_text') : t('dialogue.expand_full_text');
    toggleBtn.setAttribute('aria-expanded', String(expanded));
  });
  wrap.append(toggleBtn);
  return wrap;
}

/**
 * 判定当前工作台是否已选定有效项目仓库（包含已选定的 unconfigured 普通目录）。
 * - 未选定 repoId 且无有效 repo/snap -> false
 * - state.repos 已加载为数组，但当前 repoId 既不在 state.repos 中且无匹配的 repo/snap -> false
 */
export function hasValidSelectedRepo(state, { repoId = null, repo = null, snap = null } = {}) {
  const effectiveSnap = snap ?? state?.snap ?? null;
  const rawId = repoId ?? state?.repoId ?? '';
  const explicitId = String(rawId || '').trim();
  if (!explicitId) {
    return Boolean(repo?.id || effectiveSnap?.repoId);
  }
  if (repo && (!repo.id || repo.id === explicitId)) return true;
  if (effectiveSnap && (!effectiveSnap.repoId || effectiveSnap.repoId === explicitId)) return true;
  if (Array.isArray(state?.repos)) {
    return state.repos.some(r => r && r.id === explicitId);
  }
  return true;
}

/**
 * 未选定有效仓库时的统一空态占位页：
 * - 单仓对话/审阅/改码/提交区与 page-primary-init-trace-btn 100% 物理零 DOM
 * - 同事只读视角展示只读空目录安全提示（0 主按钮、0 新建/导入入口）
 * - 制作者视角按 writable 启用或禁用「+ 新建项目 / 导入既有目录」（!writable 优先置 disabled 并附只读提示）
 */
export function renderEmptyNoRepoPlaceholder(doc, {
  pageId = 'dialogue',
  hostEl = null,
  writable = true,
  isReadOnlyConsumer = false,
} = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const pageRoot = mk('div', null, 'st-wb-section-stack st-clean-page-stack');
  pageRoot.setAttribute('data-testid', `clean-panel-${pageId}`);

  pageRoot.append(renderCanonicalPageSummaryStrip(doc, {
    hostEl,
    pageId,
    statusTone: 'zinc',
    exitAssertionsPassed: false,
    conclusionText: isReadOnlyConsumer
      ? t('common.readonly_view_current_open_unselected_project_dir')
      : (writable
        ? t('common.current_unselected_valid_project_left_project_list_switch_new_project_import_dir')
        : t('common.current_place_readonly_mode_readonly_unselected_valid_project_new_import_entry_disable')),
    primaryAction: null,
    secondaryActions: [],
  }));

  if (isReadOnlyConsumer) {
    const roCard = mk('section', null, 'st-card st-wb-panel-card');
    roCard.setAttribute('data-testid', 'colleague-unconfigured-readonly-card');
    const head = mk('div', null, 'st-focus-card-head');
    head.append(
      mk('h2', t('common.current_unselected_project_dir'), 'st-wb-h3'),
      badge(t('common.readonly_safe_protect'), 'zinc'),
    );
    roCard.append(
      head,
      mk('p', t('common.current_workbench_unselected_published_project_original_disk_file_keep_readonly_no_change_example_published_tool_available_tools_list_project_switcher_safe_back'), 'st-muted-xs'),
    );
    pageRoot.append(roCard);
    return pageRoot;
  }

  const emptyWsCard = mk('section', null, 'st-card st-wb-panel-card');
  emptyWsCard.setAttribute('data-testid', 'clean-empty-workspace-card');
  emptyWsCard.append(
    mk('h2', t('common.current_open_project_dir'), 'st-wb-h3'),
    mk(
      'p',
      writable
        ? t('common.workbench_restored_status_original_disk_file_keep_zero_change_template_new_project_readonly_isolated_open_local_folder')
        : t('common.current_workbench_place_readonly_mode_readonly_original_disk_file_keep_zero_change_new_project_import_local_dir_entry'),
      'st-muted-xs',
    ),
  );
  const emptyCtaRow = mk('div', null, 'st-graph-controls');
  const newProjBtn = testBtn(
    t('common.new_project'),
    'empty-workspace-new-project-btn',
    writable ? 'st-btn st-btn-install-cta' : 'st-btn',
    () => {
      if (!writable) return;
      doc?.getElementById?.('newAssistantBtn')?.click?.();
    },
    !writable,
  );
  newProjBtn.title = writable ? t('common.template_new_project') : t('common.current_place_readonly_mode_readonly_forbid_new_project');
  const importDirBtn = testBtn(
    t('common.import_dir'),
    'empty-workspace-import-dir-btn',
    'st-btn',
    () => {
      if (!writable) return;
      doc?.getElementById?.('sidebarImportDirBtn')?.click?.();
    },
    !writable,
  );
  importDirBtn.title = writable ? t('common.import_local_project_doc_dir') : t('common.current_place_readonly_mode_readonly_forbid_import_dir');
  emptyCtaRow.append(newProjBtn, importDirBtn);
  emptyWsCard.append(emptyCtaRow);
  if (!writable) {
    const roHint = mk('p', t('common.readonly_mode_readonly_forbid_new_project_import_dir_example_create_mount_project_standard_writable'), 'st-muted-xs');
    roHint.setAttribute('data-testid', 'empty-workspace-readonly-hint');
    emptyWsCard.append(roHint);
  }
  pageRoot.append(emptyWsCard);
  return pageRoot;
}

/**
 * 判定当前模块在右栏微观准出树中的全部断言是否均已达标（completed）
 */
export function areModuleExitAssertionsAllPassed(state, snap, opts, moduleId, fallbackReady = false) {
  const lp = opts?.lifecycleProgress || snap?.lifecycleProgress || state?.snap?.lifecycleProgress || null;
  const nodes = lp?.subpathTreesByModule?.[moduleId]?.nodes;
  if (Array.isArray(nodes) && nodes.length > 0) {
    return nodes.every(n => n && n.status === 'completed');
  }
  return Boolean(fallbackReady);
}

/**
 * 共享页面顶栏副标题与主次操作挂载原语（架构真源见 artifacts/design/design-studio-ui-architecture.md）。
 *
 * 契约要求（由 test/ui-v1-contract-dom.test.mjs 强制校验）：
 * 1. 所有在页面注册表中登记的 mountClean*Module 必须调用本原语渲染唯一无框内联副标题（data-testid="clean-page-inline-subtitle"），
 *    严禁重建独立卡片式顶部摘要横条；
 * 2. 本页操作按钮统一挂载或复用中央主舞台底部 .stage-primary-cta-bar（data-testid="stage-primary-cta-bar"），
 *    避免顶栏或主画布重复出现多处主按钮；
 * 3. 仅当 exitAssertionsPassed === true（本页准出体检项全员达标）时才为主操作点亮实心 .st-btn-primary，
 *    未达标时自动降级为描边次级按钮，确保每屏最多 1 个实心强调色主按钮。
 */
function isSameOrDescendant(ancestor, target) {
  if (!ancestor || !target) return false;
  if (ancestor === target) return true;
  if (typeof ancestor.contains === 'function') return Boolean(ancestor.contains(target));
  for (const ch of ancestor.children || []) {
    if (isSameOrDescendant(ch, target)) return true;
  }
  return false;
}

export function renderCanonicalPageSummaryStrip(doc, {
  pageId,
  hostEl = null,
  testId = null,
  conclusionText = '',
  statusTone = 'zinc',
  tone,
  metaBadges = [],
  primaryAction = null,
  secondaryActions = [],
  innerTestId = null,
  exitAssertionsPassed = false,
} = {}) {
  const { mk, badge, testBtn } = createDom(doc);
  const effectiveTone = tone || statusTone || 'zinc';
  const isExitReady = Boolean(exitAssertionsPassed);

  const sub = mk('div', null, 'st-page-inline-subtitle');
  sub.setAttribute('data-testid', testId || 'clean-page-inline-subtitle');
  sub.dataset.summaryReady = isExitReady ? '1' : '0';
  sub.setAttribute('data-summary-ready', isExitReady ? '1' : '0');
  if (pageId) sub.setAttribute('data-page-id', pageId);

  const left = mk('div', null, 'st-page-inline-subtitle-main');
  const dot = mk('span', null, `st-summary-dot is-${effectiveTone}`);
  dot.setAttribute('aria-hidden', 'true');
  const textEl = mk('p', conclusionText, 'st-page-inline-subtitle-text');
  left.append(dot, textEl);

  if (Array.isArray(metaBadges) && metaBadges.length > 0) {
    const metaRow = mk('span', null, 'st-page-inline-subtitle-meta');
    for (const mb of metaBadges) {
      if (mb && mb.label) metaRow.append(badge(mb.label, mb.tone || 'zinc'));
    }
    if ((metaRow.children?.length ?? metaRow.childNodes?.length ?? 0) > 0) {
      left.append(metaRow);
    }
  }
  sub.append(left);

  const validSecondary = (Array.isArray(secondaryActions) ? secondaryActions : []).filter(Boolean);
  let acts = null;
  if (validSecondary.length > 0 || primaryAction || innerTestId) {
    acts = mk('div', null, 'st-tabbar-cta-actions');
    if (innerTestId) acts.setAttribute('data-testid', innerTestId);
    for (const act of validSecondary) {
      const cleanSecTokens = String(act.className || 'st-btn st-btn-xs')
        .split(/\s+/)
        .filter(c => c && c !== 'st-btn-primary');
      if (!cleanSecTokens.includes('st-btn-xs')) cleanSecTokens.push('st-btn-xs');
      const secCls = cleanSecTokens.join(' ');
      const b = testBtn(act.label, act.testId || null, secCls, act.onClick, Boolean(act.disabled));
      if (act.id) b.id = act.id;
      if (act.title) b.title = act.title;
      acts.append(b);
    }
    if (primaryAction) {
      const loadingSuffix = String(primaryAction.accentClass || '').includes('is-loading') ? ' is-loading' : '';
      const cleanAccent = String(primaryAction.accentClass || '')
        .split(/\s+/)
        .filter(c => c && c !== 'st-btn-primary')
        .join(' ');
      const pbCls = isExitReady
        ? `st-btn st-btn-xs st-btn-primary${loadingSuffix}`
        : (cleanAccent ? `st-btn st-btn-xs ${cleanAccent}` : 'st-btn st-btn-xs');
      const pb = testBtn(
        primaryAction.label,
        primaryAction.testId || 'stage-primary-cta',
        pbCls,
        primaryAction.onClick,
        Boolean(primaryAction.disabled),
      );
      pb.setAttribute('data-stage-primary-cta', '1');
      if (primaryAction.id) pb.id = primaryAction.id;
      if (primaryAction.title) pb.title = primaryAction.title;
      acts.append(pb);
    }
  }

  const cleanHostEl = doc?.getElementById?.('cleanShellHost') || null;
  const htmlEl = doc?.documentElement || null;
  const isEmbedDoc = htmlEl?.getAttribute?.('data-embed') === '1';
  const shellModeAttr = htmlEl?.getAttribute?.('data-shell-mode') || '';
  const targetMatchesCleanHost = !hostEl || isSameOrDescendant(cleanHostEl, hostEl);
  const mountInStageHost = Boolean(
    cleanHostEl
    && targetMatchesCleanHost
    && !cleanHostEl.hidden
    && !cleanHostEl.classList?.contains?.('hidden')
    && !isEmbedDoc
    && (!shellModeAttr || shellModeAttr === 'clean'),
  );
  if (mountInStageHost) {
    const hostKids = Array.isArray(cleanHostEl.children)
      ? cleanHostEl.children
      : (cleanHostEl.children ? [...cleanHostEl.children] : []);
    let ctaBar = hostKids.find(c => c?.getAttribute?.('data-testid') === 'stage-primary-cta-bar') || null;
    if (acts) {
      if (!ctaBar) {
        ctaBar = mk('div', null, 'stage-primary-cta-bar');
        ctaBar.setAttribute('data-testid', 'stage-primary-cta-bar');
        cleanHostEl.append(ctaBar);
      } else {
        ctaBar.replaceChildren();
      }
      if (pageId) ctaBar.setAttribute('data-page-id', pageId);
      ctaBar.append(acts);
    } else if (ctaBar) {
      if (typeof ctaBar.remove === 'function') ctaBar.remove();
      else if (Array.isArray(cleanHostEl.children)) {
        cleanHostEl.children = cleanHostEl.children.filter(c => c !== ctaBar);
      }
    }
  } else if (acts) {
    const ctaBar = mk('div', null, 'stage-primary-cta-bar');
    ctaBar.setAttribute('data-testid', 'stage-primary-cta-bar');
    if (pageId) ctaBar.setAttribute('data-page-id', pageId);
    ctaBar.append(acts);
    sub.append(ctaBar);
  }

  return sub;
}

export function applyReadOnlyLockToButton(btn, tipText) {
  if (!btn) return btn;
  btn.disabled = true;
  btn.setAttribute?.('data-readonly-locked', '1');
  btn.setAttribute?.('aria-disabled', 'true');
  if (typeof btn.classList?.add === 'function') btn.classList.add('is-readonly-locked');
  else if (!String(btn.className || '').split(/\s+/).includes('is-readonly-locked')) {
    btn.className = `${String(btn.className || '').trim()} is-readonly-locked`.trim();
  }
  if (tipText) btn.title = String(tipText);
  return btn;
}

export function syncInPageReviewGateBannerDedup(cleanHost, observation) {
  if (!cleanHost || typeof cleanHost.querySelectorAll !== 'function') return;
  const dedupActive = Boolean(
    observation?.visible
    && observation?.globalAlertActive
    && ['GLOBAL_STAGE2_REVIEW_PENDING', 'GLOBAL_REVIEW_GATE_BLOCKED'].includes(String(observation?.topGlobalIssue?.code || ''))
    && [3, 4, 5].includes(Number(observation?.stageNum)),
  );
  const banners = cleanHost.querySelectorAll('[data-testid="stage-review-gate-blocker"]') || [];
  for (const banner of banners) {
    if (!banner) continue;
    const kids = Array.isArray(banner.children) ? banner.children : (banner.children ? [...banner.children] : []);
    const distinction = banner.querySelector?.('[data-testid="orch-review-gate-history-distinction"]')
      || kids.find(c => c?.getAttribute?.('data-testid') === 'orch-review-gate-history-distinction')
      || null;
    if (dedupActive) {
      banner.setAttribute?.('data-deduped-by-action-bar', '1');
      if (distinction) {
        banner.hidden = false;
        banner.removeAttribute?.('aria-hidden');
        banner.className = 'st-notice-banner is-info is-compact-deduped';
        for (const child of kids) {
          if (child === distinction) continue;
          child.hidden = true;
          child.setAttribute?.('data-deduped-hidden', '1');
        }
      } else {
        banner.hidden = true;
        banner.setAttribute?.('aria-hidden', 'true');
      }
    } else {
      banner.removeAttribute?.('data-deduped-by-action-bar');
      banner.hidden = false;
      banner.removeAttribute?.('aria-hidden');
      if (distinction) banner.className = 'st-notice-banner is-warn st-graph-controls';
      for (const child of kids) {
        if (child?.getAttribute?.('data-deduped-hidden') === '1') {
          child.hidden = false;
          child.removeAttribute?.('data-deduped-hidden');
        }
      }
    }
  }
}
