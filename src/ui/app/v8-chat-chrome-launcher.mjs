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
// 项目上下文条、发布门禁气泡与首页意图启动器。

import {
  callV1ApiWithFallback,
  isPlainLanguageMode,
  promoteAssetDraftRelease,
} from '../tri-shell-state.mjs';
import {
  appActions,
  el,
  isDemoMode,
  sanitizeSidebarLabel,
  state,
} from './state-and-dom.mjs';
import {
  fetchV1WithCsrf,
  showStudioToast,
} from './api-and-feedback.mjs';

function renderPublishGateInline() {
  const pop = document.getElementById('publishGatePopover');
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  if (!pop || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const showPop = v8.publishPopoverOpen && nav.activeScreen === 'project' && !isColleague;
  pop.hidden = !showPop;
  pop.classList.toggle('hidden', !showPop);
  if (!showPop) return;

  const asset = appActions.getActiveAsset();
  const evalPassed = Boolean(asset?.evalPassed);
  pop.replaceChildren();

  const lamps = el('div', null, 'three-lamp-inline-row');
  lamps.setAttribute('data-testid', 'three-lamp-convergence-bar');

  const mkLamp = (tid, text, ok) => {
    const sp = el('span', null, 'lamp-item');
    sp.setAttribute('data-testid', tid);
    sp.append(el('span', null, `lamp-dot ${ok ? 'ok' : 'warn'}`), el('span', text));
    return sp;
  };
  lamps.append(
    mkLamp('lamp-input-ready', '1. 业务规则输入就绪', true),
    mkLamp('lamp-rules-locked', '2. 红线措施已人工锁定', true),
    mkLamp('lamp-redlines-passed', evalPassed ? '3. 全部回归测试已通过' : '3. 待运行验证绿灯解锁', evalPassed),
  );

  const confirmBtn = el('button', evalPassed ? `确认发布正式版 (${asset?.draftVersion || '新版'})` : '请先在左侧运行验证解锁', 'pill-btn primary');
  confirmBtn.type = 'button';
  confirmBtn.id = 'lockAsDailyToolBtn';
  confirmBtn.setAttribute('data-testid', 'lock-as-daily-tool-btn');
  confirmBtn.disabled = !evalPassed || nav.consumerLockMode === 'locked_consumer';
  confirmBtn.addEventListener('click', async () => {
    if (!evalPassed) return;
    const nextVer = asset?.draftVersion || 'v2.2';
    const sliceId = asset?.assetId || appActions.getScenarioKey() || 'primary-slice';
    const nextRelId = `rel-${sliceId}-${nextVer}`;
    try {
      if (asset?.hasDraft) {
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/releases/promote-draft',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId,
              releaseId: nextRelId,
              nextVersionLabel: nextVer,
              csrfToken: state.csrfToken || null,
            }),
          },
          null,
        );
      } else {
        await callV1ApiWithFallback(
          fetchV1WithCsrf,
          '/api/studio/releases/promote',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId,
              releaseId: nextRelId,
              csrfToken: state.csrfToken || null,
            }),
          },
          null,
        );
      }
      promoteAssetDraftRelease(v8.dualTrackAssets, asset?.assetId);
      v8.publishPopoverOpen = false;
      await appActions.flushUiStateSave();
      showStudioToast(`已正式发布 ${nextVer}！左侧资产列表已收口为绿标 ${nextVer}`, { tone: 'emerald' });
      appActions.renderTriView();
    } catch (err) {
      if (asset) asset.evalPassed = false;
      showStudioToast(`发布失败：${err?.message || '请先完成服务端验证门禁'}`, { tone: 'warn' });
      appActions.renderTriView();
    }
  });

  pop.append(lamps, confirmBtn);
}

export function renderProjectContextChrome() {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  const strip = document.getElementById('projectContextStrip');
  const breadcrumb = document.getElementById('projectStageBreadcrumb');
  const pubPill = document.getElementById('publishedStatusPill');
  const trackSw = document.getElementById('assetTrackSwitcher');
  const tabPub = document.getElementById('trackTabPublishedBtn');
  const tabDraft = document.getElementById('trackTabDraftBtn');
  const startIterBtn = document.getElementById('startNextIterationBtn');
  const discardDraftBtn = document.getElementById('discardIterationDraftBtn');
  const vgBadge = document.getElementById('vocabularyGuardBadge');
  const densityGuidedBtn = document.getElementById('densityGuidedBtn');
  const densityWorkbenchBtn = document.getElementById('densityWorkbenchBtn');
  const roleBtn = document.getElementById('rolePreviewToggle');
  const canvasToggleBtn = document.getElementById('rightCanvasToggleBtn');
  const evalBtn = document.getElementById('runRedlineGateBtn');
  const pubGateBtn = document.getElementById('publishGateTriggerBtn');
  const directorPop = document.getElementById('protoDirectorPopover');

  if (!strip || !nav) return;

  const isColleague = nav.entryRole === 'colleague' || nav.previewRole === 'colleague';
  const showStrip = !appActions.isCleanShellActive() && nav.activeScreen === 'project' && nav.activeScenario !== 'classic_wizard';
  strip.classList.toggle('hidden', !showStrip);
  if (directorPop) {
    const showProto = Boolean(isDemoMode && !isColleague && !nav.isEmbed);
    directorPop.hidden = !showProto;
    directorPop.classList.toggle('hidden', !showProto);
  }

  const asset = appActions.getActiveAsset();
  const isAssetScenario = nav.activeScenario === 'itsm' || nav.activeScenario === 'itsm_revision' || nav.activeScenario === 'travel';
  const hasDraft = Boolean(asset?.hasDraft);

  if (breadcrumb) {
    breadcrumb.replaceChildren(
      el('span', asset && isAssetScenario ? asset.title : '当前构建工作台', 'badge badge-blue'),
    );
  }

  // Situation A vs B
  if (pubPill) {
    const showSitA = !isColleague && isAssetScenario && !hasDraft;
    pubPill.classList.toggle('hidden', !showSitA);
    if (showSitA) {
      pubPill.textContent = `线上正式版 ${asset.publishedVersion} 运行中（同事使用不受影响）`;
    }
  }
  if (startIterBtn) {
    const showStart = !isColleague && isAssetScenario && !hasDraft;
    startIterBtn.classList.toggle('hidden', !showStart);
    if (showStart) {
      const m = /^v(\d+)\.(\d+)$/i.exec(asset?.publishedVersion || 'v2.1');
      const nextVer = m ? `v${m[1]}.${Number(m[2]) + 1}` : 'v2.2';
      startIterBtn.textContent = `继续迭代 (开启 ${nextVer} 草稿) ->`;
    }
  }
  if (trackSw) {
    const showSw = !isColleague && isAssetScenario && hasDraft;
    trackSw.classList.toggle('hidden', !showSw);
    if (tabPub) tabPub.classList.toggle('active', asset?.activeTrack === 'published');
    if (tabDraft) tabDraft.classList.toggle('active', asset?.activeTrack !== 'published');
  }
  if (discardDraftBtn) {
    const showDisc = !isColleague && isAssetScenario && hasDraft;
    discardDraftBtn.classList.toggle('hidden', !showDisc);
  }

  // Right controls
  if (vgBadge) {
    const isPlain = isPlainLanguageMode(nav);
    vgBadge.textContent = isPlain ? '纯净词表' : '制作人';
    vgBadge.className = `badge ${isPlain ? 'badge-green' : 'badge-blue'}`;
  }
  if (densityGuidedBtn && densityWorkbenchBtn) {
    densityGuidedBtn.classList.toggle('active', nav.densityMode !== 'workbench');
    densityWorkbenchBtn.classList.toggle('active', nav.densityMode === 'workbench');
    densityWorkbenchBtn.disabled = isColleague || nav.consumerLockMode === 'locked_consumer';
  }
  if (roleBtn) {
    const canToggleColleaguePreview = nav.entryRole !== 'colleague' && nav.consumerLockMode !== 'locked_consumer';
    roleBtn.hidden = !canToggleColleaguePreview;
    roleBtn.disabled = !canToggleColleaguePreview;
    roleBtn.textContent = (isColleague && canToggleColleaguePreview) ? '退出同事预览' : '预览同事视图';
  }
  if (canvasToggleBtn) {
    canvasToggleBtn.textContent = nav.rightCanvasOpen !== false ? '画布已开启' : '展开画布';
  }
  if (evalBtn) {
    evalBtn.classList.toggle('hidden', isColleague || !showStrip);
    evalBtn.textContent = asset?.evalPassed ? '回归验证已通过 ✓' : '运行验证';
  }
  if (pubGateBtn) {
    pubGateBtn.classList.toggle('hidden', isColleague || !showStrip);
    pubGateBtn.textContent = '发布';
  }

  renderPublishGateInline();
  void v8;
}

export function renderHomeIntentLauncher(host) {
  const nav = state.navState;
  const v8 = appActions.ensureV8State();
  host.replaceChildren();

  const hero = el('div', null, 'launcher-hero');
  hero.append(
    el('h1', '今天想构建或核对什么任务？'),
    el('p', '直接用大白话描述目标并附带规范或材料，系统自动为您隔离保护工作副本。', 'st-muted-xs'),
  );
  host.append(hero);

  const hasRealEcosystem = state.repos.length > 1 || (state.repos[0]?.nodeCount || 0) > 5;
  const isCodeSpecLauncher = v8.launcherAttachment === 'code_spec';
  const isColleagueOrLocked = nav.entryRole === 'colleague'
    || nav.previewRole === 'colleague'
    || nav.consumerLockMode === 'locked_consumer';
  if (hasRealEcosystem && !isCodeSpecLauncher && !isColleagueOrLocked && state.repos.length > 0) {
    const primaryReal = state.repos.find(r => r.id === state.repoId) || state.repos[0];
    const realBar = el('div', null, 'slim-banner real-launcher-bar');
    realBar.setAttribute('data-testid', 'launcher-real-repo-bar');
    realBar.append(
      el('span', `已发现 ${state.repos.length} 个本地真实项目（当前：${sanitizeSidebarLabel(primaryReal?.displayName || primaryReal?.name || '本地工作区')}）`, 'st-muted-xs'),
      (() => {
        const g = el('div', null, 'st-focus-title-row');
        const openBtn = el('button', '打开真实项目全景画布 ->', 'pill-btn outlined');
        openBtn.type = 'button';
        openBtn.setAttribute('data-testid', 'launcher-open-real-repo-btn');
        openBtn.addEventListener('click', () => {
          if (primaryReal) void appActions.openRealProjectInStudio(primaryReal.id);
        });
        const dirBtn = el('button', '＋ 打开本地目录', 'pill-btn outlined');
        dirBtn.type = 'button';
        dirBtn.disabled = nav.consumerLockMode === 'locked_consumer';
        dirBtn.addEventListener('click', () => appActions.openAddRepoModal({ allowUnconfigured: true }));
        g.append(openBtn, dirBtn);
        return g;
      })(),
    );
    host.append(realBar);
  }

  if (!v8.launcherResumeDismissed) {
    const resumeBar = el('div', null, 'slim-banner');
    resumeBar.setAttribute('data-testid', 'launcher-resume-banner');
    resumeBar.id = 'launcherResumeBanner';
    resumeBar.append(
      el('span', '继续上次草稿：ITSM 月度工单聚类核对 (v1.5 修订工作台)', 'st-muted-xs'),
      (() => {
        const g = el('div', null, 'st-focus-title-row');
        const go = el('button', '继续迭代 ->', 'pill-btn outlined');
        go.type = 'button';
        go.setAttribute('data-testid', 'launcher-resume-btn');
        go.addEventListener('click', () => {
          v8.selectedAssetId = 'itsm';
          nav.activeScenario = 'itsm';
          nav.activeScreen = 'project';
          appActions.switchTriViewAndRender('wizard');
        });
        const dis = el('button', '收起', 'pill-btn');
        dis.type = 'button';
        dis.setAttribute('data-testid', 'launcher-resume-dismiss-btn');
        dis.addEventListener('click', () => {
          v8.launcherResumeDismissed = true;
          appActions.renderFocusView();
        });
        g.append(go, dis);
        return g;
      })(),
    );
    host.append(resumeBar);
  }

  const starterOuter = el('div', null, 'bezel-outer');
  starterOuter.id = 'scratchStarterCard';
  starterOuter.setAttribute('data-testid', 'scratch-starter-card');
  const starterInner = el('div', null, 'bezel-inner');

  const ta = el('textarea', null, 'launcher-textarea');
  ta.id = 'st-focus-chat-input';
  ta.setAttribute('data-testid', 'wizard-rule-instruction-input');
  ta.placeholder = '描述想新建的自动化工具、代码审查规则或业务检查口径；支持按需挂入规范文档或项目目录...';
  ta.value = v8.launcherDraftText || '';
  ta.addEventListener('input', () => { v8.launcherDraftText = ta.value; });
  starterInner.append(ta);

  // Attached file chips (with clickable × removal)
  const attBar = el('div', null, 'launcher-attachment-bar');
  attBar.setAttribute('data-testid', 'launcher-attachment-bar');
  for (const chipFile of v8.launcherAttachedFiles) {
    const ch = el('span', null, 'attach-chip');
    const rmBtn = el('button', '×', 'attach-chip-remove');
    rmBtn.type = 'button';
    rmBtn.setAttribute('data-testid', `launcher-chip-remove-${chipFile.id}`);
    rmBtn.setAttribute('aria-label', `移除 ${chipFile.name}`);
    rmBtn.addEventListener('click', () => {
      v8.launcherAttachedFiles = v8.launcherAttachedFiles.filter(f => f.id !== chipFile.id);
      if (v8.launcherAttachedFiles.length === 0) v8.launcherAttachment = null;
      appActions.renderFocusView();
    });
    ch.append(el('span', chipFile.name), rmBtn);
    attBar.append(ch);
  }
  starterInner.append(attBar);

  // Only show probe card when Excel quote sample is explicitly mounted (NEVER in code_spec!)
  if (v8.launcherAttachment === 'excel_quote') {
    const probeOuter = el('div', null, 'bezel-outer');
    probeOuter.setAttribute('data-testid', 'scratch-sheet-probe-card');
    probeOuter.id = 'scratchSheetProbeCard';
    const probeInner = el('div', null, 'bezel-inner');
    const row = el('div', null, 'st-focus-card-head');
    const sel = el('select', null, 'pill-btn');
    sel.setAttribute('data-testid', 'scratch-sheet-select');
    for (const sn of ['报价主表', '供应商明细表']) {
      const op = el('option', sn);
      op.value = sn;
      sel.append(op);
    }
    const replaceBtn = el('button', '换表', 'pill-btn');
    replaceBtn.type = 'button';
    replaceBtn.setAttribute('data-testid', 'scratch-replace-sheet-btn');
    row.append(sel, replaceBtn);

    const confRow = el('div', null, 'st-focus-title-row');
    const mkConf = (colKey, tid, lbl) => {
      const l = el('label', null, 'st-focus-title-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(v8.launcherQuoteProbe.confidentialCols[colKey]);
      cb.setAttribute('data-testid', tid);
      cb.addEventListener('change', () => { v8.launcherQuoteProbe.confidentialCols[colKey] = Boolean(cb.checked); });
      l.append(cb, el('span', lbl, 'st-muted-xs'));
      return l;
    };
    confRow.append(
      mkConf('price', 'scratch-sensitive-col-price', '进货底价脱敏'),
      mkConf('idcard', 'scratch-sensitive-col-idcard', '联系人证件号掩码'),
    );
    const extraDet = el('details', null);
    extraDet.setAttribute('data-testid', 'scratch-extra-columns-details');
    extraDet.append(el('summary', '其余非保密字段共 14 项'));
    probeInner.append(row, confRow, extraDet);
    probeOuter.append(probeInner);
    starterInner.append(probeOuter);
  }

  const footRow = el('div', null, 'st-focus-cta-bar');
  const leftTools = el('div', null, 'st-focus-title-row');
  const pickBtn = el('button', '＋ 添加目录或文件', 'pill-btn outlined');
  pickBtn.type = 'button';
  pickBtn.setAttribute('data-testid', 'scratch-pick-local-file-btn');
  pickBtn.addEventListener('click', () => {
    v8.launcherAttachedFiles = [{ id: 'custom-dir', name: '本地工作目录 (已索引)' }];
    appActions.renderFocusView();
  });

  const isCodeSpec = v8.launcherAttachment === 'code_spec';
  const isExcelQuote = v8.launcherAttachment === 'excel_quote';

  if (!isExcelQuote) {
    const loadCodeBtn = el('button', '挂载代码规范样例', 'pill-btn');
    loadCodeBtn.type = 'button';
    loadCodeBtn.id = 'scratchLoadCodeSpecBtn';
    loadCodeBtn.setAttribute('data-testid', 'scratch-load-code-spec-btn');
    loadCodeBtn.addEventListener('click', () => {
      v8.launcherAttachment = 'code_spec';
      v8.launcherAttachedFiles = [
        { id: 'glaf4-spec', name: 'GLAF4代码安全审查规范.md' },
        { id: 'java-auth', name: 'UserAuthService.java' },
      ];
      if (!v8.launcherDraftText) {
        v8.launcherDraftText = '基于 GLAF4 规范核查认证过滤与空口令放行漏洞';
      }
      appActions.renderFocusView();
    });
    leftTools.append(loadCodeBtn);
  }

  // TC-013 硬门禁：挂入代码规范后严格隐藏报价表样例按钮且 launcher 内零「表格/空值/敏感列/Excel」文本
  if (!isCodeSpec) {
    const loadQuoteBtn = el('button', '挂载含敏感列报价表样例', 'pill-btn');
    loadQuoteBtn.type = 'button';
    loadQuoteBtn.id = 'scratchLoadSampleBtn';
    loadQuoteBtn.setAttribute('data-testid', 'scratch-load-sample-btn');
    loadQuoteBtn.addEventListener('click', () => {
      v8.launcherAttachment = 'excel_quote';
      v8.launcherAttachedFiles = [{ id: 'quote-xlsx', name: '2026Q4供应商报价清单.xlsx' }];
      if (!v8.launcherDraftText) {
        v8.launcherDraftText = '核对供应商报价超限项，并隔离保护底价列';
      }
      appActions.renderFocusView();
    });
    leftTools.append(loadQuoteBtn);
  }

  if (v8.launcherDraftText) {
    const clrBtn = el('button', '清空', 'pill-btn');
    clrBtn.type = 'button';
    clrBtn.setAttribute('data-testid', 'scratch-clear-rule-btn');
    clrBtn.addEventListener('click', () => {
      v8.launcherDraftText = '';
      appActions.renderFocusView();
    });
    leftTools.append(clrBtn);
  }
  leftTools.prepend(pickBtn);

  const expandBtn = el('button', '开始构建 ->', 'pill-btn primary');
  expandBtn.type = 'button';
  expandBtn.id = 'scratchExpandWorkbenchBtn';
  expandBtn.setAttribute('data-testid', 'scratch-expand-workbench-btn');
  expandBtn.addEventListener('click', () => {
    nav.activeScreen = 'project';
    nav.activeScenario = v8.launcherAttachment === 'code_spec'
      ? 'code_review'
      : (v8.launcherAttachment === 'excel_quote' ? 'scratch_quote' : 'scratch_blank');
    if (v8.launcherDraftText) {
      const scKey = appActions.getScenarioKey();
      const turns = appActions.getScenarioTurns(scKey);
      if (!turns.some(t => t.text === v8.launcherDraftText)) {
        turns.push({ id: `u-${Date.now()}`, role: 'user', text: v8.launcherDraftText });
      }
    }
    appActions.switchTriViewAndRender('wizard');
  });
  footRow.append(leftTools, expandBtn);
  starterInner.append(footRow);
  starterOuter.append(starterInner);
  host.append(starterOuter);

  // Three secondary outlined cards
  const grid3 = el('div', null, 'launcher-grid-3');
  const mkCard = (tid, title, desc, onClick, selected = false) => {
    const bo = el('div', null, 'bezel-outer');
    const bi = el('div', null, `bezel-inner launcher-card${selected ? ' selected-card' : ''}`);
    bi.setAttribute('role', 'button');
    bi.setAttribute('tabindex', '0');
    bi.setAttribute('data-testid', tid);
    bi.append(el('strong', title), el('div', desc, 'st-muted-xs'));
    bi.addEventListener('click', onClick);
    bo.append(bi);
    return bo;
  };
  grid3.append(
    mkCard('launcher-card-scratch', '从零构建专属能力', '挂入代码仓、规范或文档即刻开始试做与验证', () => expandBtn.click()),
    mkCard('launcher-card-handoff', '承接外部助手交接包', '无缝接力 WorkBuddy / Claude Code / Codex / Kimi 上下文', () => {
      v8.handoffData = { id: 'demo-handoff', fromHost: 'workbuddy', title: 'ITSM 交接清单' };
      v8.handoffIncorporated = false;
      v8.selectedAssetId = 'itsm';
      nav.activeScenario = 'itsm';
      nav.activeScreen = 'project';
      appActions.switchTriViewAndRender('wizard');
    }),
    mkCard('launcher-card-daily', '直接运行已发布工具', '使用同事已验收的正式版本开展日常业务', () => {
      v8.launcherDailyExpanded = !v8.launcherDailyExpanded;
      appActions.renderFocusView();
    }, v8.launcherDailyExpanded),
  );
  host.append(grid3);

  const dailyPanel = el('div', null, `bezel-outer${v8.launcherDailyExpanded ? '' : ' hidden'}`);
  dailyPanel.setAttribute('data-testid', 'launcher-daily-tools-panel');
  const dInner = el('div', null, 'bezel-inner st-focus-title-row');
  for (const a of v8.dualTrackAssets) {
    const tBtn = el('button', `${a.title} (${a.publishedVersion})`, 'pill-btn outlined');
    tBtn.type = 'button';
    tBtn.setAttribute('data-testid', `launcher-daily-tool-${a.toolId}`);
    tBtn.addEventListener('click', () => {
      v8.selectedAssetId = a.assetId;
      v8.dailyToolExplicitLaunch = true;
      appActions.switchTriViewAndRender('run');
    });
    dInner.append(tBtn);
  }
  dailyPanel.append(dInner);
  host.append(dailyPanel);
}
