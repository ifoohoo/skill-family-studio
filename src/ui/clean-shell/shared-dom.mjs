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

import { createStatusBadgeNode } from '../tri-shell-state.mjs';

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
  let activeTotal = 0;
  let activeApproved = 0;
  let activeDeferred = 0;
  let activePending = 0;
  let activeReviewing = 0;
  let changesCount = 0;
  let missingIndependentReceiptCount = 0;
  const missingIndependentReceiptPathSet = new Set();
  let baselineTotal = 0;
  let referenceTotal = 0;

  const flatAnns = Array.isArray(state?.annotations)
    ? state.annotations
    : (state?.annotations instanceof Map
        ? [...state.annotations.values()].flat()
        : Object.values(state?.annotations || {}).flat());
  const unresolvedAnnsByTarget = new Map();
  let unresolvedAnnotations = 0;
  for (const a of flatAnns) {
    if (!a || a.resolved) continue;
    const t = String(a.target || '');
    if (prefix && t.startsWith('repo:') && !t.startsWith(prefix)) continue;
    unresolvedAnnotations += 1;
    unresolvedAnnsByTarget.set(t, (unresolvedAnnsByTarget.get(t) || 0) + 1);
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
    if (isSupportTier) {
      const hasStrictPass = hasValidReceiptForGate(it, true);
      if (eff === 'changes_requested') changesCount += 1;
      else if (eff === 'approved') {
        if (hasStrictPass) {
          activeApproved += 1;
        } else {
          activePending += 1;
          missingIndependentReceiptCount += 1;
          const relPath = String(it.path || it.relPath || '').trim().replace(/\\/g, '/');
          if (relPath) missingIndependentReceiptPathSet.add(relPath);
        }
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

  const blockingCount = activePending + activeReviewing + changesCount + activeDeferred;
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
  const otherBlocking = Math.max(0, (reviewGate.blockingCount || 0) - (reviewGate.missingIndependentReceiptCount || 0));
  const parts = [];
  if ((reviewGate.missingIndependentReceiptCount || 0) > 0) {
    parts.push(`尚缺 ${reviewGate.missingIndependentReceiptCount} 篇异构独立审阅收据`);
  }
  if (otherBlocking > 0) {
    parts.push(`本轮尚有 ${otherBlocking} 篇方案文档未完成审阅签收`);
  }
  if ((reviewGate.unresolvedAnnotations || 0) > 0) {
    parts.push(`尚有 ${reviewGate.unresolvedAnnotations} 条未解决审阅批注`);
  }
  const countTxt = parts.join('；') || '本轮方案文档尚未完成审阅签收';
  banner.append(
    mk('span', `前置审阅门禁阻断：${countTxt}，完成审阅签收前不允许进入下一步。`),
  );
  if (typeof onGoReview === 'function') {
    banner.append(
      testBtn('前往阶段②审阅 ›', 'stage-review-gate-goto-review-btn', 'st-btn st-btn-xs', onGoReview),
    );
  }
  return banner;
}

export function renderStage2InlineSubTabs(doc, {
  activeTab = 'requirements',
  activeSubView = 'ledger',
  reviewDecided = 0,
  reviewTotal = 0,
  onSwitchTab = null,
  onSwitchSubView = null,
} = {}) {
  const { mk } = createDom(doc);
  const curSub = activeSubView || 'ledger';
  const nav = mk('nav', null, 'st-stage2-inline-subtabs');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', '方案设计二级视图');
  nav.setAttribute('data-testid', 'studio-stage2-inline-subtabs');

  const tabDefs = [
    {
      cleanTab: 'requirements',
      subView: 'ledger',
      testId: 'req-subview-ledger',
      id: null,
      label: '需求清单',
      active: activeTab === 'requirements' && curSub === 'ledger',
    },
    {
      cleanTab: 'requirements',
      subView: 'review',
      testId: 'req-subview-review',
      id: 'stage2TabReviewBtn',
      label: Number(reviewTotal) > 0
        ? `逐篇文档审阅 (${Number(reviewDecided || 0)}/${Number(reviewTotal)})`
        : '逐篇文档审阅',
      active: activeTab === 'requirements' && curSub === 'review',
    },
    {
      cleanTab: 'requirements',
      subView: 'slices',
      testId: 'req-subview-slices',
      id: 'stage2TabSlicesBtn',
      label: '拆分进度',
      active: activeTab === 'requirements' && curSub === 'slices',
    },
    {
      cleanTab: 'graph',
      subView: null,
      testId: 'module-tab-graph',
      id: null,
      label: '制品图谱',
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
      ? '只读查阅视角：当前未打开或未选定任何可用项目目录。'
      : (writable
        ? '当前未选定有效项目，可从左侧项目列表切换，或点击下方新建项目、导入既有目录。'
        : '当前处于只读浏览模式（--readonly）且未选定有效项目，新建与导入入口已禁用。'),
    primaryAction: null,
    secondaryActions: [],
  }));

  if (isReadOnlyConsumer) {
    const roCard = mk('section', null, 'st-card st-wb-panel-card');
    roCard.setAttribute('data-testid', 'colleague-unconfigured-readonly-card');
    const head = mk('div', null, 'st-focus-card-head');
    head.append(
      mk('h2', '当前未选定可用项目目录', 'st-wb-h3'),
      badge('只读安全保护', 'zinc'),
    );
    roCard.append(
      head,
      mk('p', '当前工作台未选定已发布项目，原始磁盘文件保持只读零改动；如需使用已发布工具，请从可用工具列表或顶部项目切换器安全返回。', 'st-muted-xs'),
    );
    pageRoot.append(roCard);
    return pageRoot;
  }

  const emptyWsCard = mk('section', null, 'st-card st-wb-panel-card');
  emptyWsCard.setAttribute('data-testid', 'clean-empty-workspace-card');
  emptyWsCard.append(
    mk('h2', '当前未打开任何项目目录', 'st-wb-h3'),
    mk(
      'p',
      writable
        ? '工作台已恢复为空闲状态，原始磁盘文件保持零改动。可从模板新建项目，或以只读隔离方式打开本地已有文件夹。'
        : '当前工作台处于只读浏览模式（--readonly），原始磁盘文件保持零改动；新建项目与导入本地目录入口已禁用。',
      'st-muted-xs',
    ),
  );
  const emptyCtaRow = mk('div', null, 'st-graph-controls');
  const newProjBtn = testBtn(
    '＋ 新建项目',
    'empty-workspace-new-project-btn',
    writable ? 'st-btn st-btn-install-cta' : 'st-btn',
    () => {
      if (!writable) return;
      doc?.getElementById?.('newAssistantBtn')?.click?.();
    },
    !writable,
  );
  newProjBtn.title = writable ? '从模板新建项目' : '当前处于只读浏览模式（--readonly），禁止新建项目';
  const importDirBtn = testBtn(
    '导入既有目录',
    'empty-workspace-import-dir-btn',
    'st-btn',
    () => {
      if (!writable) return;
      doc?.getElementById?.('sidebarImportDirBtn')?.click?.();
    },
    !writable,
  );
  importDirBtn.title = writable ? '导入本地既有项目或文档目录' : '当前处于只读浏览模式（--readonly），禁止导入新目录';
  emptyCtaRow.append(newProjBtn, importDirBtn);
  emptyWsCard.append(emptyCtaRow);
  if (!writable) {
    const roHint = mk('p', '只读模式（--readonly）下禁止新建项目或导入目录；如需创建或接入项目，请以标准可写模式重新启动工作台。', 'st-muted-xs');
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
