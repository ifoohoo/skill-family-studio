// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU012
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @design design-studio-ui-architecture

import {
  buildReviewStatusFlowSvg,
  buildTriLayerLockSvg,
} from '../diagram-svg.mjs';
import { renderGuideQuickGlossaryCard, resolveGuideReturnTitle } from './guide-status-glossary.mjs';
import {
  CLEAN_TAB_LABELS,
  appActions,
  el,
  elRich,
  state,
  wrapProseTable,
} from './state-and-dom.mjs';

function triggerGuideAction(actionId) {
  if (actionId === 'open-repo-switcher') {
    const pop = document.getElementById('st-repo-popover');
    const trig = document.getElementById('st-repo-trigger');
    pop.hidden = false;
    trig?.setAttribute('aria-expanded', 'true');
    appActions.renderRepoPopover();
    document.getElementById('st-repo-search')?.focus();
  } else if (actionId === 'go-tab-dialogue') {
    if (appActions.isCleanShellActive()) appActions.switchCleanTab('dialogue');
    else appActions.switchTab('workbench');
  } else if (actionId === 'go-tab-lifecycle') appActions.switchTab('lifecycle');
  else if (actionId === 'go-tab-graph') appActions.switchTab('graph');
  else if (actionId === 'go-tab-alignment') { state.reviewMode = 'alignment'; appActions.switchTab('review'); }
  else if (actionId === 'start-guided-review') appActions.startGuidedReview();
  else if (actionId === 'go-tab-cross-doc') {
    const upBinding = (state.alignment?.upstreamBindings?.bindings || [])[0];
    const pfDrift = (state.alignment?.portfolio?.items || []).find(i => (i.issues || []).length > 0);
    if (upBinding) {
      appActions.jumpToRepoAndItem(state.repoId, upBinding.localUid, 'review', 'reader');
    } else if (pfDrift?.allocations?.[0]?.targetRepoId) {
      appActions.jumpToRepoAndItem(pfDrift.allocations[0].targetRepoId, pfDrift.allocations[0].targetUid, 'review', 'reader');
    } else {
      state.reviewMode = 'reader';
      appActions.switchTab('review');
    }
  } else if (actionId === 'go-tab-review') { state.reviewMode = 'reader'; appActions.switchTab('review'); }
  else if (actionId === 'open-export-drawer') appActions.openExportDrawer();
  else if (actionId === 'go-tab-runtime') { state.rtView = 'tasks'; appActions.switchTab('runtime'); }
  else if (actionId === 'go-tab-fleet') { state.rtView = 'fleet'; appActions.switchTab('runtime'); }
  else if (actionId === 'go-tab-diag') { state.rtView = 'diag'; appActions.switchTab('runtime'); }
}

function renderGuideFallbackCard(visualSec) {
  const card = el('div', null, 'st-reading-step');
  card.setAttribute('data-testid', 'guide-text-fallback-card');
  card.append(
    el('p', '按照顶部五个阶段从左到右推进即可完成闭环；常规阶段右侧常驻准出体检单，逐篇文档审阅页改由内嵌右栏承载签收与退回，操作手册页收起右栏以留出宽敞阅读区。', 'st-muted-xs'),
  );
  const grid = el('div', null, 'st-guide-visual-grid');
  for (const step of [
    { idx: '①', title: '连好执行引擎并理清四维澄清体检', desc: '在「① 构想与对话」确认已连上本机执行引擎与工作流扩展，再通过对话或从文档提取需求理清业务目标与红线。' },
    { idx: '②', title: '管清需求清单、逐篇审阅与制品图谱', desc: '在「② 方案设计」的二级四视图中核对需求清单、三栏逐篇文档审阅签收、查看拆分进度与制品图谱依赖。' },
    { idx: '③', title: '跟进开发任务与多会话协作', desc: '在「③ 开发与任务」查看左侧规格任务与右侧多宿主会话进度，在隔离草稿里调试不干扰线上版本。' },
    { idx: '④', title: '跑通自动化测试与样例验证', desc: '在「④ 测试与验证」通过右上方工具栏运行冒烟或全量自动化测试，并用真实业务样例完成验收集。' },
    { idx: '⑤', title: '核验准出后启用正式版或分享试用', desc: '审阅、测试与隐私预检全部通过后，在「⑤ 试用与发布」启用正式版，也可随时预检导出离线试用分享包。' },
  ]) {
    const c = el('div', null, 'st-guide-visual-card');
    c.append(el('span', step.idx, 'st-badge st-badge-indigo'), el('strong', step.title), el('div', step.desc, 'st-muted-xs'));
    grid.append(c);
  }
  card.append(grid);
  visualSec.replaceChildren(
    el('h2', '二、五步操作流程速览', ''),
    card,
  );
}

let guideVisualSeq = 0;

function normalizeManualAssetSrc(rawPath) {
  const s = String(rawPath || '').trim().replace(/^\.\//, '');
  if (!s) return '';
  if (s.startsWith('/api/studio/manual-assets/')) return s;
  return `/api/studio/manual-assets/${s.replace(/^\/+/, '')}`;
}

function openGuideShotLightbox(src, title) {
  if (typeof document === 'undefined' || !src) return;
  document.getElementById('st-guide-shot-lightbox')?.remove();
  const backdrop = el('div', null, 'st-guide-shot-lightbox');
  backdrop.id = 'st-guide-shot-lightbox';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', title || '操作指引大图预览');

  const frame = el('div', null, 'st-guide-shot-lightbox-inner');
  const head = el('div', null, 'st-guide-shot-lightbox-head');
  const cap = el('strong', title || '界面步骤高清大图');
  const closeBtn = el('button', '关闭', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.append(cap, closeBtn);

  const fullImg = document.createElement('img');
  fullImg.className = 'st-guide-shot-lightbox-img';
  fullImg.src = src;
  fullImg.alt = title || '操作指引大图预览';

  const hint = el('div', '点击空白处或按 Escape 键关闭放大预览', 'st-guide-shot-lightbox-hint');
  frame.append(head, fullImg, hint);
  frame.addEventListener('click', ev => ev.stopPropagation());
  backdrop.addEventListener('click', () => backdrop.remove());
  backdrop.append(frame);
  document.body.append(backdrop);
}

function mountGuideManualVisualSection(visualSec) {
  const mySeq = ++guideVisualSeq;
  renderGuideFallbackCard(visualSec);
  if (typeof fetch !== 'function') return;

  void fetch('/api/studio/manual-assets/manual-manifest.json', { cache: 'no-store' })
    .then(async res => {
      if (!res || !res.ok) return null;
      return res.json().catch(() => null);
    })
    .then(manifest => {
      if (mySeq !== guideVisualSeq || visualSec.isConnected === false) return;
      const steps = Array.isArray(manifest?.steps)
        ? manifest.steps
        : (Array.isArray(manifest?.items) ? manifest.items : []);
      if (!steps.length) {
        renderGuideFallbackCard(visualSec);
        return;
      }

      const hdr = el('h2', '二、图解操作步骤快览', '');
      const intro = el(
        'p',
        '顺着下方分步实拍图从上往下操作即可；每张图已标出重点操作顺序。注：截图中深色色块为自动隐私打码示意，用于保护本机访问口令与敏感样本不外泄；点击任意配图可放大查看原图。',
        'st-muted-xs',
      );
      const grid = el('div', null, 'st-guide-visual-grid');

      let renderedShots = 0;
      const sanitizeManualManifestCopy = rawStr => String(rawStr || '')
        .replace(/多智能体\s*CLI\s*池/g, '本机执行引擎')
        .replace(/本机\s*CLI\s*池/g, '本机执行引擎')
        .replace(/多\s*CLI\s*池/g, '本机执行引擎')
        .replace(/\bCLI\s*池/g, '本机执行引擎')
        .replace(/通过\s*1A\s*交接[、,，]\s*1B\s*导入目录(?:或|与)\s*1C\s*空白新建/g, '通过承接交接、导入目录或空白新建')
        .replace(/\b1A\s*交接\b/g, '承接交接')
        .replace(/\b1B\s*导入目录\b/g, '导入目录')
        .replace(/\b1C\s*空白新建\b/g, '空白新建')
        .replace(/\bDSH\b/g, 'DeepSeek Harness')
        .replace(/左下角胶囊转为健康绿态/g, '左下角执行引擎显示绿点就绪状态')
        .replace(/左下角引擎胶囊/g, '左下角执行引擎面板');
      const liveGuideStepById = new Map(
        (Array.isArray(state.guide?.manualSteps) ? state.guide.manualSteps : [])
          .filter(s => s && s.stepId)
          .map(s => [s.stepId, s]),
      );
      steps.forEach((rawStep, idx) => {
        const liveStep = liveGuideStepById.get(rawStep.stepId) || null;
        const step = liveStep ? { ...rawStep, ...liveStep } : rawStep;
        const imgSrc = normalizeManualAssetSrc(
          step.annotatedImagePath || step.screenshotPath || step.imagePath || step.pngPath || step.image || step.file || step.src,
        );
        if (!imgSrc) return;
        renderedShots += 1;
        const card = el('div', null, 'st-guide-visual-card');
        const head = el('div', null, 'st-focus-card-head');
        head.append(
          el('strong', sanitizeManualManifestCopy(step.title || step.stepTitle || step.name || `步骤 ${idx + 1}`)),
          el('span', sanitizeManualManifestCopy(step.moduleLabel || `步骤 ${idx + 1}`), 'st-badge st-badge-indigo'),
        );
        card.append(head);

        const scenarioText = sanitizeManualManifestCopy(step.intent || '').trim();
        const actionText = sanitizeManualManifestCopy(step.actionSummary || step.lookAtRegion || '').trim();
        const changeText = sanitizeManualManifestCopy(step.expectedSignal || step.expectation || '').trim();
        const addMetaLine = (label, text) => {
          if (!text) return;
          const line = el('div', null, 'st-guide-step-meta-line');
          line.append(el('strong', `${label}：`), document.createTextNode(text));
          card.append(line);
        };
        addMetaLine('适用场景', scenarioText);
        addMetaLine('操作步骤（看哪点哪）', actionText);
        if (changeText && changeText !== scenarioText && changeText !== actionText) {
          addMetaLine('完成后界面变化', changeText);
        } else if (!scenarioText && !actionText && step.summary) {
          card.append(el('div', String(step.summary), 'st-muted-xs'));
        }

        const img = document.createElement('img');
        img.className = 'st-guide-shot-img';
        img.setAttribute('data-testid', 'guide-inline-annotated-shot');
        img.alt = step.title || `操作指引图 ${idx + 1}`;
        img.title = '点击放大查看高清原图';
        img.loading = 'lazy';
        img.src = imgSrc;
        img.addEventListener('click', () => openGuideShotLightbox(imgSrc, step.title || `步骤 ${idx + 1}`));
        img.addEventListener('error', () => {
          if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
            renderGuideFallbackCard(visualSec);
          }
        });
        card.append(img);
        grid.append(card);
      });

      if (renderedShots === 0) {
        renderGuideFallbackCard(visualSec);
        return;
      }
      visualSec.replaceChildren(hdr, intro, grid);
    })
    .catch(() => {
      if (mySeq === guideVisualSeq && visualSec.isConnected !== false) {
        renderGuideFallbackCard(visualSec);
      }
    });
}

export function renderGuidePanel() {
  const host = document.getElementById('st-panel-guide');
  host.replaceChildren();
  const g = state.guide;
  if (!g) return;

  const LEGACY_TAB_LABELS = { workbench: '引导向导', lifecycle: '全周期协同', review: '审阅与对齐', graph: '制品图谱', runtime: '运行监控', guide: '手册' };
  const inClean = appActions.isCleanShellActive();
  const prevTab = inClean
    ? (state.lastNonGuideCleanTab && state.lastNonGuideCleanTab !== 'guide' ? state.lastNonGuideCleanTab : 'dialogue')
    : (state.lastNonGuideLegacyTab && state.lastNonGuideLegacyTab !== 'guide' ? state.lastNonGuideLegacyTab : 'graph');
  const prevTabTitle = resolveGuideReturnTitle(state, inClean, prevTab, CLEAN_TAB_LABELS, LEGACY_TAB_LABELS);
  const onExitGuide = () => {
    if (inClean) appActions.switchCleanTab(prevTab);
    else appActions.switchTab(prevTab);
  };

  const roConsumerGuide = appActions.isCleanReadOnlyConsumer();
  const escBar = el('div', null, 'st-guide-escape-bar');
  escBar.id = 'guideEscapeBar';
  escBar.setAttribute('data-testid', 'guide-escape-bar');
  const backBtn = el(
    'button',
    roConsumerGuide ? '← 返回使用工作台' : `← 返回工作台（回到「${prevTabTitle}」）`,
    'st-btn st-btn-primary',
  );
  backBtn.type = 'button';
  backBtn.setAttribute('data-testid', 'guide-back-to-workbench-btn');
  backBtn.addEventListener('click', onExitGuide);
  const rightWrap = el('div', null, 'st-guide-escape-bar-right');
  const hint = el('span', '按 Esc 随时返回', 'st-muted-xs');
  rightWrap.append(hint);
  escBar.append(backBtn, rightWrap);
  host.append(escBar);

  if (roConsumerGuide) {
    const cBanner = el('div', null, 'st-guided-banner');
    const cbLeft = el('div');
    const cH1 = el('h1', '同事日常使用说明', '');
    cH1.style.margin = '0 0 4px 0';
    const cSub = el('p', '当前处于同事只读使用模式：只需安心运行作者已发布的正式工具，任何点击都不会误改底层规则或配置。', 'st-muted-xs');
    cSub.style.margin = '0';
    cbLeft.append(cH1, cSub);
    cBanner.append(cbLeft);
    host.append(cBanner);

    const howCard = el('section', null, 'st-card st-guide-section');
    howCard.setAttribute('data-testid', 'colleague-guide-overview-card');
    const howList = el('ol', null, 'st-guide-onboarding-list');
    for (const [lead, body] of [
      ['如何开始使用：', '作者发布正式版本后，主页面会自动显示可运行的日常工具；按页面提示放入待检查的文件或录入内容，点击运行即可查看结果。'],
      ['发现结果不准确怎么办：', '在结果列表里可直接标记不符项并填写原因，一键导出脱敏反馈交回作者修正；你的原始敏感数据不会外泄。'],
      ['提示「等待作者发布正式版」怎么办：', '说明制作人还在完成测试与盲测把关；你可以通知制作人完成后点击页面上的「刷新检查发布状态」按钮，无需自己配置任何环境。'],
    ]) {
      const li = el('li');
      li.append(el('strong', lead), document.createTextNode(body));
      howList.append(li);
    }
    howCard.append(el('h2', '三步上手日常使用', ''), howList);
    host.append(howCard);

    const safeCard = el('section', null, 'st-card st-guide-section');
    safeCard.append(
      el('h2', '只读安全保护说明', ''),
      el('p', '工作台已自动隐藏所有研发、需求修改和发布配置入口，左侧仅保留侧栏展开按钮与浅色 / 深色外观切换。你无需安装任何插件或工具，随时点击顶部「返回使用工作台」或按 Esc 即可回到日常运行界面。', 'st-muted-xs'),
    );
    host.append(safeCard);
    return;
  }

  const noRepos = state.repos.length === 0;
  const repoActionIds = new Set(['open-repo-switcher', 'go-tab-graph', 'go-tab-alignment', 'start-guided-review', 'go-tab-cross-doc', 'go-tab-review', 'open-export-drawer']);

  const guideHeader = el('div', null, 'st-card st-guide-section');
  guideHeader.id = 'st-guide-sec-onboard';
  const h1 = el('h1', g.title, '');
  h1.style.margin = '0 0 4px 0';
  const subP = el('p', g.subtitle, 'st-muted-xs');
  subP.style.margin = '0 0 10px 0';
  const obList = el('ul', null, 'st-guide-onboarding-list');
  for (const [lead, body] of [
    ['左栏（新建 / 导入 / 项目 / 引擎 / 外观 / 组件）：', '管理已有项目、新建或导入本地目录；左下角独立提供「引擎」（查看本机智能体连通状态与隐私脱敏档位）、「外观」（浅色/深色主题切换）与「组件」（界面扩展能力开关）入口。'],
    ['顶栏（五步主线与独立二级栏）：', '固定按 ① 构想与对话 → ② 方案设计（二级栏并列：需求清单 / 逐篇文档审阅 / 拆分进度 / 制品图谱） → ③ 开发与任务 → ④ 测试与验证 → ⑤ 试用与发布 依次推进。'],
    ['中区（当前阶段主画布）：', '① 实时对话与从文档提取需求预演；② 需求清单、三栏逐篇文档审阅（左目录 + 中正文 + 右签收退回）、拆分进度与制品图谱；③ 任务清单与会话进度；④ 运行自动化测试与查看用例；⑤ 发布准出核验与离线试用分享。'],
    ['右栏（动态进度与人工返工退回单）：', '在常规阶段展示当前待办体检单与人工返工退回提醒；在逐篇文档审阅页改由内嵌右栏承载签收与「本地返工清单」，操作手册页收起右栏以留出宽敞阅读区。'],
  ]) {
    const li = el('li');
    li.append(el('strong', lead), document.createTextNode(body));
    obList.append(li);
  }
  const replayRow = el('div', null, 'st-focus-card-head');
  replayRow.setAttribute('data-testid', 'guide-onboarding-replay-card');
  replayRow.style.marginTop = '10px';
  replayRow.append(
    el('span', '想在真实界面重温五步引导？随时点击右侧按钮重播，不影响现有数据。', 'st-muted-xs'),
    (() => {
      const rb = el('button', '重新看新手引导', 'st-btn st-btn-xs');
      rb.type = 'button';
      rb.setAttribute('data-testid', 'onboarding-replay-btn');
      rb.addEventListener('click', () => { void appActions.startReplayOnboarding(); });
      return rb;
    })(),
  );
  guideHeader.append(h1, subP, el('h2', '一、一分钟看懂工作台分区', ''), obList, replayRow);

  // F-09 + B-P0-1 + B-P1-6: 左侧单一真源目录 + 实时搜索框 + 右侧内容双栏手册布局
  const guideShell = el('div', null, 'st-guide-shell');
  const guideTocAside = el('aside', null, 'st-card st-guide-toc-aside');
  guideTocAside.setAttribute('data-testid', 'guide-left-toc');
  const guideSearchWrap = el('div', null, 'st-guide-search-wrap');
  const guideSearchInp = el('input', null, 'st-input');
  guideSearchInp.type = 'search';
  guideSearchInp.placeholder = '搜索手册章节或关键词…';
  guideSearchInp.setAttribute('data-testid', 'guide-search-input');
  const clearSearchBtn = el('button', '×', 'st-guide-search-clear');
  clearSearchBtn.type = 'button';
  clearSearchBtn.hidden = true;
  clearSearchBtn.setAttribute('aria-label', '清空搜索关键词');
  clearSearchBtn.setAttribute('data-testid', 'guide-search-clear-btn');
  guideSearchWrap.append(guideSearchInp, clearSearchBtn);

  const guideHitBadge = el('span', '', 'st-badge st-badge-indigo st-guide-hit-badge');
  guideHitBadge.hidden = true;
  guideHitBadge.setAttribute('data-testid', 'guide-search-hit-badge');

  const guideTocList = el('div', null, 'st-guide-toc-list');
  const guideEmptyMatch = el('div', '没有匹配该关键词的手册章节，请换一个词试试。', 'st-muted-xs');
  guideEmptyMatch.hidden = true;
  guideTocAside.append(el('strong', '手册目录'), guideSearchWrap, guideHitBadge, guideTocList);

  const guideMain = el('div', null, 'st-guide-main-col');
  guideMain.append(guideHeader, guideEmptyMatch);
  guideShell.append(guideTocAside, guideMain);
  host.append(guideShell);
  const sectionHost = guideMain;
  const quickGlossaryCard = renderGuideQuickGlossaryCard(el, g.quickGlossary);
  if (quickGlossaryCard) sectionHost.append(quickGlossaryCard);

  // 二、图解操作步骤快览
  const visualSec = el('section', null, 'st-card st-guide-section');
  visualSec.id = 'st-guide-manual-visual-host';
  visualSec.setAttribute('data-testid', 'guide-visual-steps-section');
  mountGuideManualVisualSection(visualSec);
  sectionHost.append(visualSec);

  // 三、这款工具解决什么问题
  const whyCard = el('div', null, 'st-card st-guide-section');
  whyCard.id = 'st-guide-sec-why';
  whyCard.append(el('h2', '三、这款工具解决什么问题', ''));
  for (const p of g.whyItExists || []) whyCard.append(elRich('p', p));
  sectionHost.append(whyCard);

  // 四、零门槛开启方式
  if (g.conversationalStart) {
    const cs = g.conversationalStart;
    const csCard = el('div', null, 'st-card st-guide-section');
    csCard.id = 'st-guide-sec-start';
    csCard.append(el('h2', '四、零门槛开启方式', ''), elRich('p', cs.intro));
    const tbl = el('table', null, 'st-prose-table');
    const th = el('thead');
    const htr = el('tr');
    htr.append(el('th', '你的目的'), el('th', '对智能体说的一句话示例'));
    th.append(htr);
    const tb = el('tbody');
    for (const sp of cs.samplePrompts || []) {
      const tr = el('tr');
      tr.append(elRich('td', sp.intent), elRich('td', sp.say));
      tb.append(tr);
    }
    tbl.append(th, tb);
    const ul = el('ul');
    for (const s of cs.behindTheScenes || []) ul.append(elRich('li', s));
    csCard.append(wrapProseTable(tbl), ul);

    if (Array.isArray(g.usageModes) && g.usageModes.length > 0) {
      const modeGrid = el('div', null, 'st-mode-grid');
      modeGrid.style.marginTop = '14px';
      for (const mode of g.usageModes) {
        const card = el('div', null, 'st-card st-mode-card');
        card.append(
          el('span', mode.audience, 'st-badge st-badge-indigo'),
          el('h3', mode.title, ''),
          elRich('p', `何时选用：${mode.whenToUse}`, 'st-muted-xs'),
          elRich('p', mode.howItWorks, ''),
        );
        card.querySelector('h3').style.margin = '4px 0';
        modeGrid.append(card);
      }
      csCard.append(modeGrid);
    }
    sectionHost.append(csCard);
  }

  // 五、按角色选择路线
  if (Array.isArray(g.roleRoutes) && g.roleRoutes.length > 0) {
    const rSec = el('div', null, 'st-card st-guide-section');
    rSec.id = 'st-guide-sec-roles';
    rSec.append(el('h2', '五、按角色选择操作路线', ''));
    for (const route of g.roleRoutes) {
      const rBox = el('div', null, 'st-reading-step');
      rBox.style.marginBottom = '12px';
      rBox.append(el('h3', route.roleTitle, ''), elRich('p', route.when, 'st-muted-xs'));
      rBox.querySelector('h3').style.margin = '0 0 4px 0';
      const stepGrid = el('div', null, 'st-guide-grid');
      stepGrid.style.margin = '10px 0 4px';
      for (const s of route.steps || []) {
        const card = el('div', null, 'st-card st-guide-step');
        const top = el('div');
        top.append(
          el('span', `步骤 ${s.step}`, 'st-badge st-badge-indigo'),
          el('h4', s.title, ''),
          elRich('p', s.detail, 'st-muted-xs'),
        );
        top.querySelector('h4').style.margin = '6px 0 4px 0';
        if (!roConsumerGuide) {
          const act = el('button', s.actionLabel, 'st-btn st-btn-primary');
          act.type = 'button';
          if (noRepos && repoActionIds.has(s.actionId)) {
            act.disabled = true;
            act.title = '当前工作区未发现受管仓库';
          }
          act.addEventListener('click', () => triggerGuideAction(s.actionId));
          card.append(top, act);
        } else {
          card.append(top);
        }
        stepGrid.append(card);
      }
      rBox.append(stepGrid);
      rSec.append(rBox);
    }
    sectionHost.append(rSec);
  }

  // 六、逐页界面全拆解
  if (Array.isArray(g.perPageAnatomy) && g.perPageAnatomy.length > 0) {
    const pCard = el('div', null, 'st-card st-guide-section');
    pCard.id = 'st-guide-sec-anatomy';
    pCard.append(el('h2', '六、逐页界面全拆解', ''));
    const pGrid = el('div', null, 'st-mode-grid');
    for (const page of g.perPageAnatomy) {
      const box = el('div', null, 'st-reading-step');
      box.style.display = 'flex';
      box.style.flexDirection = 'column';
      box.style.justifyContent = 'space-between';
      const inner = el('div');
      inner.append(el('h3', page.page, ''), elRich('p', `何时看这里：${page.when}`, 'st-muted-xs'));
      inner.firstChild.style.margin = '0 0 4px 0';
      const ul = el('ul');
      for (const a of page.areas || []) ul.append(elRich('li', a));
      inner.append(ul);
      box.append(inner);
      if (!roConsumerGuide && page.actionId && page.actionLabel) {
        const goBtn = el('button', page.actionLabel, 'st-btn st-btn-primary');
        goBtn.type = 'button';
        goBtn.style.alignSelf = 'flex-start';
        goBtn.style.marginTop = '8px';
        if (noRepos && repoActionIds.has(page.actionId)) {
          goBtn.disabled = true;
          goBtn.title = '当前工作区未发现受管仓库';
        }
        goBtn.addEventListener('click', () => triggerGuideAction(page.actionId));
        box.append(goBtn);
      }
      pGrid.append(box);
    }
    pCard.append(pGrid);
    sectionHost.append(pCard);
  }

  // 七、状态流转图与防呆速查
  const diagCard = el('div', null, 'st-card st-guide-section');
  diagCard.id = 'st-guide-sec-diagrams';
  diagCard.append(el('h2', '七、状态流转图与防呆速查', ''));
  diagCard.append(el('h3', '1. 审阅五态流转图（自动感知与手动签收）', ''));
  const svgWrap1 = el('div', null, 'st-guide-svg-wrap');
  svgWrap1.append(buildReviewStatusFlowSvg(document));
  diagCard.append(svgWrap1);

  const tbl = el('table', null, 'st-prose-table st-guide-kv-table');
  const thead = el('thead');
  const headTr = el('tr');
  for (const h of ['状态标识', '触发与自动感知条件', '业务含义']) headTr.append(el('th', h));
  thead.append(headTr);
  const tbody = el('tbody');
  for (const r of g.statusRules || []) {
    const tr = el('tr');
    const td1 = el('td');
    td1.append(el('strong', r.badge));
    tr.append(td1, elRich('td', r.trigger), elRich('td', r.meaning));
    tbody.append(tr);
  }
  tbl.append(thead, tbody);
  diagCard.append(wrapProseTable(tbl));

  if (g.alignmentGuide) {
    diagCard.append(el('h3', '2. 需求、设计与代码测试双向核对图', ''));
    const svgWrap2 = el('div', null, 'st-guide-svg-wrap');
    svgWrap2.append(buildTriLayerLockSvg(document));
    diagCard.append(svgWrap2);

    const engDet = el('details', null, 'st-details-box');
    engDet.setAttribute('data-testid', 'guide-eng-alignment-codes-fold');
    engDet.append(el('summary', '展开开发者工程状态与告警码对照表（日常业务审阅可跳过）'));
    const engBody = el('div', null, 'st-details-body');

    const satTbl = el('table', null, 'st-prose-table st-guide-kv-table');
    const satHead = el('thead');
    const satHr = el('tr');
    satHr.append(el('th', '满足状态'), el('th', '判定条件与业务含义'));
    satHead.append(satHr);
    const satBody = el('tbody');
    for (const st of g.alignmentGuide.satisfactionStates || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', st.badge), document.createTextNode(' ('), el('code', st.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', st.meaning));
      satBody.append(tr);
    }
    satTbl.append(satHead, satBody);

    const driftTbl = el('table', null, 'st-prose-table st-guide-kv-table');
    const dHead = el('thead');
    const dHr = el('tr');
    dHr.append(el('th', '告警标识与工程码'), el('th', '识别到什么问题'), el('th', '推荐处理动作'));
    dHead.append(dHr);
    const dBody = el('tbody');
    for (const dr of g.alignmentGuide.driftChecks || []) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('strong', dr.badge), document.createTextNode(' ('), el('code', dr.code), document.createTextNode(')'));
      tr.append(td1, elRich('td', dr.meaning), elRich('td', dr.action));
      dBody.append(tr);
    }
    driftTbl.append(dHead, dBody);
    const driftWrap = wrapProseTable(driftTbl);
    driftWrap.style.marginTop = '12px';
    engBody.append(wrapProseTable(satTbl), driftWrap);
    engDet.append(engBody);
    diagCard.append(engDet);
  }
  if (Array.isArray(g.shortcutsAndGuards) && g.shortcutsAndGuards.length > 0) {
    diagCard.append(el('h3', '3. 常用操作防呆与快捷键速查', ''));
    const scTbl = el('table', null, 'st-prose-table st-guide-shortcuts-table');
    const scHead = el('thead');
    const scHr = el('tr');
    scHr.append(el('th', '快捷键 / 触发行为'), el('th', '精确结果与防呆保护'));
    scHead.append(scHr);
    const scBody = el('tbody');
    for (const row of g.shortcutsAndGuards) {
      const tr = el('tr');
      const td1 = el('td');
      td1.append(el('code', row.key));
      tr.append(td1, elRich('td', row.desc));
      scBody.append(tr);
    }
    scTbl.append(scHead, scBody);
    diagCard.append(wrapProseTable(scTbl));
  }
  sectionHost.append(diagCard);

  // 八、高频疑问解答
  if (Array.isArray(g.faq) && g.faq.length > 0) {
    const fCard = el('div', null, 'st-card st-guide-section');
    fCard.id = 'st-guide-sec-faq';
    fCard.append(el('h2', '八、高频疑问解答', ''));
    for (const f of g.faq) {
      const fBox = el('div', null, 'st-reading-step');
      fBox.style.marginBottom = '8px';
      fBox.append(elRich('strong', `Q：${f.q}`), elRich('p', `A：${f.a}`, 'st-muted-xs'));
      fBox.lastChild.style.margin = '4px 0 0';
      fCard.append(fBox);
    }
    const cliDet = el('details', null, 'st-details-box');
    cliDet.append(elRich('summary', '附录：脚本自动化 CLI 与 `.studio-workspace.json` 配置参考（日常由智能体代劳，按需展开）'));
    const cliBody = el('div', null, 'st-details-body');
  const cliLines = [
    '# 只读探测当前仓库角色（单仓 / 高阶仓 / 子技能项目）与推荐启动参数',
    'npx skill-family-studio inspect-setup --root /absolute/project/path --json',
    '# 按单仓或关联套组安全生成 .studio-workspace.json',
    'npx skill-family-studio init-workspace --root /absolute/project/path --mode related',
    '# 幂等守护启动或复用单端口控制台（未收录当前仓时自动隔离分配空闲端口）',
    'npx skill-family-studio ensure --root /absolute/project/path --port 57630',
    '# 离线导出设计态、双向对齐与运行态快照 / 核验本地 Node 与离线资产',
    'npx skill-family-studio snapshot --root /absolute/project/path && npx skill-family-studio doctor --root /absolute/project/path',
  ].join('\n');
  const wsExample = JSON.stringify({
    schemaVersion: '1.0',
    role: 'portfolio',
    title: '我的业务域规划工作区',
    scanRoots: ['..', '../sub-skills'],
    groupLabels: { 'my-domain': '业务域技能族' },
    collections: [
      { id: 'domain-stories', kind: 'lifecycle-story-pack', storiesJson: 'artifacts/stories/stories.json', explanationsDir: 'artifacts/stories/explanations' },
      { id: 'business-diagrams', kind: 'archify-model-scenes', manifestJson: 'artifacts/diagrams/model-and-scenes.json' },
    ],
  }, null, 2);
  cliBody.append(
    el('pre', cliLines, 'st-code-block'),
    elRich('p', '声明式多仓配置 `.studio-workspace.json` 示例（可放在高阶规划仓根目录，或等价写入 `artifact-graph.config.yaml` 顶层 `studio` 节）：', 'st-muted-xs'),
    el('pre', wsExample, 'st-code-block'),
  );
    cliDet.append(cliBody);
    fCard.append(cliDet);
    sectionHost.append(fCard);
  }

  const allGuideSections = [...sectionHost.querySelectorAll('.st-guide-section')];
  const tocButtons = [];
  const scrollGuideSectionToTop = secEl => {
    if (!secEl) return;
    const escEl = document.getElementById('guideEscapeBar');
    const stickyHeight = escEl?.getBoundingClientRect ? Math.ceil(escEl.getBoundingClientRect().height) : 48;
    const scrollContainers = [
      document.getElementById('st-main-canvas'),
      document.getElementById('st-panel-guide'),
      document.querySelector('.clean-main-stage'),
    ].filter(c => c && c.scrollHeight > c.clientHeight + 4);
    const scrollHost = scrollContainers[0] || null;
    if (scrollHost && secEl.getBoundingClientRect && scrollHost.getBoundingClientRect) {
      const hostRect = scrollHost.getBoundingClientRect();
      const secRect = secEl.getBoundingClientRect();
      const targetTop = Math.max(0, scrollHost.scrollTop + (secRect.top - hostRect.top) - stickyHeight - 12);
      scrollHost.scrollTop = targetTop;
    } else if (typeof window !== 'undefined' && secEl.getBoundingClientRect) {
      const topbar = document.querySelector('.st-topbar, .clean-topbar');
      const topbarH = topbar?.getBoundingClientRect ? Math.ceil(topbar.getBoundingClientRect().height) : 56;
      const targetY = Math.max(0, (window.scrollY || 0) + secEl.getBoundingClientRect().top - topbarH - stickyHeight - 12);
      window.scrollTo({ top: targetY, behavior: 'auto' });
    } else {
      secEl.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }
  };
  allGuideSections.forEach((sec, idx) => {
    const lbl = (sec.querySelector('h2')?.textContent || `章节 ${idx + 1}`).trim();
    const btn = el('button', lbl, `st-guide-toc-btn${idx === 0 ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.dataset.targetId = sec.id || '';
    btn.addEventListener('click', () => {
      tocButtons.forEach(x => x.classList.toggle('is-active', x === btn));
      scrollGuideSectionToTop(sec);
    });
    tocButtons.push(btn);
    guideTocList.append(btn);
  });
  const highlightRecords = [];
  const autoOpenedDetails = [];
  const restoreGuideHighlights = () => {
    while (autoOpenedDetails.length) { const d = autoOpenedDetails.pop(); if (d) d.open = false; }
    for (let i = highlightRecords.length - 1; i >= 0; i -= 1) {
      const rec = highlightRecords[i];
      if (!rec?.parent) continue;
      if (rec.hadNoChildren) {
        if (typeof rec.parent.replaceChildren === 'function') rec.parent.replaceChildren();
        else if (Array.isArray(rec.parent.children)) rec.parent.children = [];
        rec.parent.textContent = rec.prevTextContent;
      } else if (typeof rec.parent.insertBefore === 'function' && rec.replacementNodes[0]?.parentNode === rec.parent) {
        rec.parent.insertBefore(rec.originalNode, rec.replacementNodes[0]);
        for (const rep of rec.replacementNodes) { if (rep.parentNode === rec.parent) rec.parent.removeChild(rep); }
      } else if (Array.isArray(rec.parent.children)) {
        const idx = rec.parent.children.indexOf(rec.replacementNodes[0]);
        if (idx >= 0) rec.parent.children.splice(idx, rec.replacementNodes.length, rec.originalNode);
      }
    }
    highlightRecords.length = 0;
  };
  const buildHighlightNodes = (rawText, qLower) => {
    const lower = rawText.toLowerCase();
    let pos = lower.indexOf(qLower);
    if (pos < 0) return null;
    const out = [];
    let cursor = 0;
    while (pos >= 0) {
      if (pos > cursor) out.push(document.createTextNode(rawText.slice(cursor, pos)));
      out.push(el('mark', rawText.slice(pos, pos + qLower.length), 'st-guide-hl'));
      cursor = pos + qLower.length;
      pos = lower.indexOf(qLower, cursor);
    }
    if (cursor < rawText.length) out.push(document.createTextNode(rawText.slice(cursor)));
    return out;
  };
  const skipHighlightTags = new Set(['svg', 'script', 'style', 'input', 'textarea', 'select', 'mark']);
  const openAncestorDetails = elNode => {
    for (let cur = elNode; cur; cur = cur.parentNode) {
      if (String(cur.tagName || '').toLowerCase() === 'details' && !cur.open) { cur.open = true; autoOpenedDetails.push(cur); }
    }
  };
  const highlightSectionMatches = (node, qLower) => {
    if (!node || skipHighlightTags.has(String(node.tagName || '').toLowerCase())) return;
    const kids = node.childNodes ? [...node.childNodes] : (Array.isArray(node.children) ? [...node.children] : []);
    if (kids.length === 0 && node.nodeType === undefined && typeof node.textContent === 'string' && node.textContent) {
      const nodes = buildHighlightNodes(node.textContent, qLower);
      if (nodes) { highlightRecords.push({ parent: node, hadNoChildren: true, prevTextContent: node.textContent }); node.textContent = ''; node.append(...nodes); openAncestorDetails(node); }
      return;
    }
    for (const ch of kids) {
      if (ch.nodeType !== 3 && ch.tagName !== '#text') { highlightSectionMatches(ch, qLower); continue; }
      const raw = typeof ch.textContent === 'string' ? ch.textContent : '';
      const repNodes = raw ? buildHighlightNodes(raw, qLower) : null;
      if (!repNodes) continue;
      if (typeof node.insertBefore === 'function' && ch.parentNode === node) {
        for (const rn of repNodes) node.insertBefore(rn, ch);
        node.removeChild(ch);
        highlightRecords.push({ parent: node, hadNoChildren: false, originalNode: ch, replacementNodes: repNodes });
        openAncestorDetails(node);
      } else if (Array.isArray(node.children)) {
        const idx = node.children.indexOf(ch);
        if (idx >= 0) { node.children.splice(idx, 1, ...repNodes); highlightRecords.push({ parent: node, hadNoChildren: false, originalNode: ch, replacementNodes: repNodes }); openAncestorDetails(node); }
      }
    }
  };
  const applyGuideSearch = () => {
    restoreGuideHighlights();
    const q = guideSearchInp.value.trim().toLowerCase();
    clearSearchBtn.hidden = !q;
    let visibleCnt = 0;
    let firstVisibleTocIdx = -1;
    allGuideSections.forEach((sec, idx) => {
      const hit = !q || (sec.textContent || '').toLowerCase().includes(q);
      sec.hidden = !hit;
      if (tocButtons[idx]) tocButtons[idx].hidden = !hit;
      if (hit) {
        if (firstVisibleTocIdx < 0) firstVisibleTocIdx = idx;
        visibleCnt += 1;
        if (q) highlightSectionMatches(sec, q);
      }
    });
    tocButtons.forEach((btn, idx) => btn.classList.toggle('is-active', idx === firstVisibleTocIdx));
    guideHitBadge.hidden = !q;
    guideHitBadge.textContent = q ? (visibleCnt > 0 ? `命中 ${visibleCnt} 节` : '未命中章节') : '';
    guideEmptyMatch.hidden = visibleCnt > 0;
    const mc = document.getElementById('st-main-canvas');
    if (mc) mc.scrollTop = 0;
    const pg = document.getElementById('st-panel-guide');
    if (pg) pg.scrollTop = 0;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  };

  guideSearchInp.addEventListener('input', applyGuideSearch);
  guideSearchInp.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && guideSearchInp.value) {
      ev.stopPropagation();
      guideSearchInp.value = '';
      applyGuideSearch();
    }
  });
  clearSearchBtn.addEventListener('click', () => {
    guideSearchInp.value = '';
    applyGuideSearch();
    guideSearchInp.focus?.();
  });
}
