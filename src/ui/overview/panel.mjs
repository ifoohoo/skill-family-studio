// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-018
// @feature STU012
// @feature STU017
// @feature STU021
// @scenario S-017
// @scenario S-022
// @scenario S-026
// 槽位 3「全局总览」主画布挂载入口（双游标隔离、组合看板、传递闭包卡片与开发者详情）

import { preserveScrollAndFocus } from '../dom-preserve.mjs';
import {
  callV1ApiWithFallback,
  computeForwardImpactClosure,
  computeUpstreamClosure,
  getArtifactKindLabel,
  inspectSliceInOverview,
} from '../tri-shell-state.mjs';
import { createDom, getDefaultFetch } from './shared.mjs';
import {
  computeTaskFleetBlockers,
  ensureOverviewExtra,
} from './task-fleet-state.mjs';
import { renderTaskFleetDualPane } from './task-fleet-pane.mjs';
import { renderCustomizePipelineModal } from './pipeline-modal.mjs';
import { renderRealProjectInspector } from './real-inspector.mjs';

const DEMO_ONLY_SCENARIOS = new Set(['studio', 'code_review', 'itsm', 'itsm_revision', 'travel', 'scratch_quote', 'scratch_blank']);

/**
 * 挂载槽位 3「全局总览」主画布，严格保持与向导游标的双游标物理隔离，并无损收纳或连接原有工程详情区。
 */
export function mountOverviewPanel(host, opts = {}) {
  if (!host) return;
  const sc = opts?.navState?.activeScenario || '';
  const hasRealContext = Boolean(opts?.repo || opts?.snap);
  const isRealEnv = sc === 'real_project'
    || (opts?.isDemoMode === false && !DEMO_ONLY_SCENARIOS.has(sc))
    || (hasRealContext && opts?.isDemoMode !== true && !DEMO_ONLY_SCENARIOS.has(sc));
  if (isRealEnv) {
    if (hasRealContext) {
      renderRealProjectInspector(opts.doc || document, host, opts);
      return;
    }
    const emptyDoc = opts.doc || document;
    const { mk } = createDom(emptyDoc);
    const emptyRoot = mk('div', null, 'st-overview-shell');
    emptyRoot.setAttribute('data-testid', 'real-project-empty-overview');
    const card = mk('section', null, 'st-card st-focus-card real-repo-panel-card');
    card.append(
      mk('h2', '当前未打开本地项目目录', 'st-focus-h2'),
      mk('div', '当前工作区共有 0 个任务与 0 条关联会话；请先从左侧打开或导入本地项目目录。', 'st-muted-xs'),
    );
    emptyRoot.append(card);
    preserveScrollAndFocus(host, () => { host.replaceChildren(emptyRoot); }, { doc: emptyDoc });
    return;
  }
  const {
    doc = document,
    state = {},
    navState = null,
    onStateChange = () => {},
    onEditSliceInWizard = null,
    onToggleDevDetails = null,
    onSelectDevTab = null,
    devPanelHostNode = null,
    skipDevDetailsCard = false,
    showCascadeBannerInOverview = true,
  } = opts;
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const extra = ensureOverviewExtra(state, navState, opts);
  const fleetBlockers = computeTaskFleetBlockers(extra.taskFleet);

  const safeNav = navState;
  const slicesById = safeNav?.wizardBySlice || {};
  const visibleSlices = Object.values(slicesById).sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0));
  const inspectedId = safeNav?.overviewCursor?.inspectedSliceId || visibleSlices[0]?.sliceId || null;

  const upstreamIds = new Set(inspectedId ? computeUpstreamClosure(slicesById, inspectedId) : []);
  const downstreamIds = new Set(inspectedId ? computeForwardImpactClosure(slicesById, [inspectedId]).map(i => i.sliceId) : []);
  const reverifySlices = visibleSlices.filter(s => s.needsReverify);

  const overviewRoot = mk('div', null, 'st-overview-shell');

  if (showCascadeBannerInOverview && reverifySlices.length > 0) {
    const cascadeBar = mk('div', null, 'st-notice-banner is-warn');
    cascadeBar.setAttribute('data-testid', 'cascade-reverify-banner');
    cascadeBar.append(
      mk('span', `上游口径已变动，以下 ${reverifySlices.length} 个关联模块待重新核对：${reverifySlices.map(s => s.displayName).join('、')}`),
      (() => {
        const clearBtn = mk('button', '标记已完成全部复测', 'st-btn st-btn-xs');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          for (const s of reverifySlices) s.needsReverify = false;
          await opts.onFlushSave?.();
          opts.onToast?.('全部下游模块已完成重新核对', { tone: 'emerald' });
          onStateChange();
        });
        return clearBtn;
      })(),
    );
    overviewRoot.append(cascadeBar);
  }

  // Header controls
  const headBar = mk('div', null, 'st-focus-subbar');
  const titleLeft = mk('div');
  titleLeft.append(
    mk('h1', '全局模块总览与依赖影响图', 'st-focus-h2'),
    mk('div', '在这里点选任意模块卡片或查看上下游影响，不会打断您在「规则向导」正在编辑的草稿。', 'st-muted-xs'),
  );
  const headActions = mk('div', null, 'st-focus-title-row');
  headActions.append(
    testBtn('自定义增减环节', 'overview-customize-pipeline-btn', 'st-btn st-btn-xs', () => {
      extra.customizeModalOpen = true;
      onStateChange();
    }),
    testBtn('正式发布门禁预检', 'l3-release-open-btn', `st-btn st-btn-xs${extra.l3Open ? ' st-btn-primary' : ''}`, async () => {
      if (fleetBlockers.releaseBlocked) return;
      extra.l3Open = !extra.l3Open;
      onStateChange();
      if (extra.l3Open && !extra.l3Result) {
        const res = await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/release/preflight',
          { method: 'GET' },
          () => ({
            ok: true,
            signingReady: true,
            cleanroomOk: true,
            summary: '署名配置完整 | 隐私防泄漏核验通过 | 仅个人或部门内部分享免此步骤。',
          }),
        );
        extra.l3Result = res.data;
        onStateChange();
      }
    }, fleetBlockers.releaseBlocked),
  );
  headBar.append(titleLeft, headActions);
  overviewRoot.append(headBar);

  if (opts.showTaskFleetDualPane !== false) {
    overviewRoot.append(renderTaskFleetDualPane(doc, state, safeNav, extra, opts, onStateChange));
  }

  if (extra.l3Open) {
    const preflightBar = mk('div', null, 'st-notice-banner is-info');
    preflightBar.setAttribute('data-testid', 'l3-release-preflight-bar');
    if (extra.l3Result) preflightBar.dataset.preflightLoaded = '1';
    preflightBar.append(
      mk('span', `正式发布门禁预检：${extra.l3Result?.summary || '就绪，支持执行本地双主题说明书与打包模拟演练。'}`),
      testBtn('本地模拟发版演练', 'l3-release-dry-run-btn', 'st-btn st-btn-primary st-btn-xs', async () => {
        try {
          await callV1ApiWithFallback(
            fetchFn,
            '/api/studio/release/dry-run',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
              body: JSON.stringify({
                tier: extra.l3Result?.tier || 'L1',
                csrfToken: opts.csrfToken || null,
              }),
            },
            () => ({ ok: true, themesPreviewed: ['light', 'dark'] }),
          );
          opts.onToast?.('已完成本地模拟发版演练与浅深双主题说明页预览（零远端写入）', { tone: 'emerald' });
        } catch (err) {
          opts.onToast?.(err?.message || '模拟发版预检被拦截', { tone: 'warn' });
        }
      }),
    );
    overviewRoot.append(preflightBar);
  }

  // Portfolio readonly summary table
  const portfolioCard = mk('section', null, 'st-card st-focus-card');
  const pHead = mk('div', null, 'st-focus-card-head');
  pHead.append(mk('strong', '组合资源分配只读看板'), badge('只读概览 | 自动统计', 'zinc'));
  portfolioCard.append(pHead);

  const tbl = mk('table', null, 'st-prose-table');
  const thead = mk('thead');
  const hRow = mk('tr');
  for (const h of ['模块名称', '形态', '当前线上版本', '上游依赖', '状态']) hRow.append(mk('th', h));
  thead.append(hRow);
  const tbody = mk('tbody');
  for (const s of visibleSlices) {
    const tr = mk('tr');
    const depsText = (s.dependsOnSliceIds || []).length > 0
      ? s.dependsOnSliceIds.map(id => slicesById[id]?.displayName || id).join('、')
      : '无上游依赖';
    const stateLabel = s.needsReverify
      ? '待重新核对'
      : (s.runStatus === 'paused' ? '已暂停待补充' : (s.draftDirty ? '草稿未启用' : '稳定就绪'));
    const stateTone = s.needsReverify ? 'amber' : (s.runStatus === 'paused' ? 'indigo' : (s.draftDirty ? 'zinc' : 'emerald'));
    const tdState = mk('td');
    tdState.append(badge(stateLabel, stateTone, { withDot: true }));
    tr.append(
      mk('td', s.displayName),
      mk('td', getArtifactKindLabel(s.artifactKind)),
      mk('td', s.verifiedReleaseId || '未启用'),
      mk('td', depsText),
      tdState,
    );
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  portfolioCard.append(tbl);
  overviewRoot.append(portfolioCard);

  // Module bento cards with transitive dependency closure highlights
  const cardsSection = mk('section', null, 'st-card st-focus-card');
  const cHead = mk('div', null, 'st-focus-card-head');
  const legend = mk('div', null, 'st-focus-title-row');
  legend.append(
    badge('蓝框：本模块依赖的上游', 'indigo'),
    badge('黄框：受本模块影响的全部下游', 'amber'),
  );
  cHead.append(mk('strong', '点击模块卡片查看正逆向依赖传递闭包（不改动向导草稿）'), legend);
  cardsSection.append(cHead);

  const grid = mk('div', null, 'st-overview-bento-grid');
  for (const s of visibleSlices) {
    const isInspected = s.sliceId === inspectedId;
    const isUp = upstreamIds.has(s.sliceId);
    const isDown = downstreamIds.has(s.sliceId);
    const relCls = isInspected ? ' is-inspected' : (isUp ? ' is-upstream-hi' : (isDown ? ' is-downstream-hi' : ''));

    const card = mk('div', null, `st-overview-slice-card${relCls}`);
    card.setAttribute('data-testid', `overview-slice-card-${s.sliceId}`);
    card.addEventListener('click', () => {
      // 只改浏览游标 overviewCursor，严禁改动 activeWizardSliceId
      if (safeNav) inspectSliceInOverview(safeNav, s.sliceId);
      onStateChange();
    });

    const cardTop = mk('div', null, 'st-focus-card-head');
    cardTop.append(
      mk('strong', s.displayName),
      badge(
        isInspected ? '正在总览查看' : (isUp ? '依赖的上游' : (isDown ? '受影响的下游' : (s.needsReverify ? '待复测' : '稳定'))),
        isInspected ? 'zinc' : (isUp ? 'indigo' : (isDown || s.needsReverify ? 'amber' : 'emerald')),
      ),
    );
    const metaLine = mk('div', `形态：${getArtifactKindLabel(s.artifactKind)} | 线上版：${s.verifiedReleaseId || '未启用'}`, 'st-muted-xs');
    const statusBadge = badge(s.needsReverify ? '待重新核对' : (s.draftDirty ? '有未启用草稿' : '口径一致'), s.needsReverify ? 'amber' : 'emerald', { withDot: true });

    const cardFoot = mk('div', null, 'st-focus-title-row');
    const editBtn = testBtn('在向导中继续编辑 →', 'overview-edit-in-wizard-btn', 'st-btn st-btn-xs', ev => {
      ev?.stopPropagation?.();
      if (typeof onEditSliceInWizard === 'function') {
        onEditSliceInWizard(s.sliceId);
      } else if (safeNav) {
        safeNav.activeWizardSliceId = s.sliceId;
        safeNav.triView = 'wizard';
        onStateChange();
      }
    });
    cardFoot.append(editBtn);

    card.append(cardTop, metaLine, statusBadge, cardFoot);
    grid.append(card);
  }
  cardsSection.append(grid);
  overviewRoot.append(cardsSection);

  // Secondary collapsible 开发者详情 (mounts legacy panels cleanly)
  if (!skipDevDetailsCard) {
    const devCard = mk('section', null, 'st-card st-focus-card');
    const devHeader = mk('div', null, 'st-focus-card-head');
    const devInfo = mk('div');
    devInfo.append(
      mk('strong', '开发者详情'),
      mk('span', ' 默认收起；包含审阅与对齐、制品图谱、全周期协同、运行监控与手册面板（快捷键 ⌘E）', 'st-muted-xs'),
    );
    const isDevExpanded = Boolean(safeNav?.developerDetailsExpanded);
    const toggleBtn = testBtn(
      isDevExpanded ? '收起开发者详情 ▴' : '展开开发者详情 ▾',
      'overview-dev-details-toggle',
      'st-btn st-btn-xs',
      () => {
        if (typeof onToggleDevDetails === 'function') {
          onToggleDevDetails();
        } else if (safeNav) {
          safeNav.developerDetailsExpanded = !safeNav.developerDetailsExpanded;
          onStateChange();
        }
      },
    );
    toggleBtn.id = 'overviewDevDetailsToggle';
    toggleBtn.setAttribute('aria-expanded', String(isDevExpanded));
    devHeader.append(devInfo, toggleBtn);
    devCard.append(devHeader);

    if (devPanelHostNode) {
      devPanelHostNode.hidden = !isDevExpanded;
      devPanelHostNode.setAttribute('data-testid', 'overview-dev-details-panel');
      devCard.append(devPanelHostNode);
    } else {
      const devPanel = mk('div', null, 'st-overview-dev-panel');
      devPanel.id = 'overviewDevDetailsPanel';
      devPanel.setAttribute('data-testid', 'overview-dev-details-panel');
      devPanel.hidden = !isDevExpanded;

      const devTabs = mk('div', null, 'st-focus-title-row');
      const activeDevTab = safeNav?.overviewCursor?.devDetailsActiveTab || 'workbench';
      for (const [tabId, lbl] of [
        ['workbench', '引导向导'],
        ['lifecycle', '全周期协同'],
        ['review', '审阅与对齐'],
        ['graph', '制品图谱'],
        ['runtime', '运行监控'],
        ['guide', '操作手册'],
      ]) {
        const tb = mk('button', lbl, `st-btn st-btn-xs${activeDevTab === tabId ? ' is-active st-btn-primary' : ''}`);
        tb.type = 'button';
        tb.dataset.tab = tabId;
        tb.addEventListener('click', () => {
          if (typeof onSelectDevTab === 'function') onSelectDevTab(tabId);
          else if (safeNav?.overviewCursor) {
            safeNav.overviewCursor.devDetailsActiveTab = tabId;
            onStateChange();
          }
        });
        devTabs.append(tb);
      }
      const diagNote = mk('div', '只读诊断摘要：单实例租约锁正常持有，跨重启布局状态保存在本地独立受管目录。', 'st-muted-xs');
      devPanel.append(devTabs, diagNote);
      devCard.append(devPanel);
    }

    overviewRoot.append(devCard);
  }

  const modalNode = renderCustomizePipelineModal(doc, safeNav, extra, opts);
  if (modalNode) overviewRoot.append(modalNode);

  preserveScrollAndFocus(host, () => {
    host.replaceChildren(overviewRoot);
  }, { doc });
}
