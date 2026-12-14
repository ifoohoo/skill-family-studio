// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 入口 ②（问答式画像选型）与入口 ③（存量体检与有序整改队列）视图模块。
 */

import { createStatusBadgeNode, stripUiEmoji } from '../tri-shell-state.mjs';
import {
  createDomHelpers,
  humanizeProfileSpecList,
  resolveDefaultProfileSelection,
} from './shared.mjs';

export function renderProfilesQaView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { repoId, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const pData = state.wbProfilesData;
  const wrap = mk('div', null, 'st-wb-section-stack');

  if (state._profilesLoadError && !pData) {
    const errCard = mk('div', null, 'st-card st-wb-panel-card');
    const alertBox = mk('div', state._profilesLoadError, 'st-wb-inline-error');
    alertBox.setAttribute('role', 'alert');
    alertBox.tabIndex = -1;
    alertBox.setAttribute('data-testid', 'wb-profile-error-summary');
    const retryBtn = mk('button', '重新读取项目画像', 'st-btn st-btn-xs');
    retryBtn.type = 'button';
    retryBtn.setAttribute('data-testid', 'wb-profile-reload-btn');
    retryBtn.addEventListener('click', () => opts.onReloadProfiles?.());
    errCard.append(alertBox, retryBtn);
    wrap.append(errCard);
    return wrap;
  }

  if (!pData) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在读取内置项目画像包与当前仓库状态…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const questions = pData.questions || [];
  const q1 = questions[0] || { prompt: '问题 1：你在做什么项目？', options: [] };
  const q2 = questions[1] || { prompt: '问题 2：是否需要叠加额外的运行端或治理能力？', options: [] };

  if (!state.wbProfileKind || !Array.isArray(state.wbProfileCustomPaths)) {
    const sel = resolveDefaultProfileSelection({
      declaredSpecs: pData.projectCheck?.declaredSpecs || opts?.snap?.profileContext?.declaredSpecs || [],
      declaredCustomPaths: pData.declaredCustomPaths || [],
      isUnconfigured: opts?.snap?.configStatus === 'unconfigured',
    });
    if (!state.wbProfileKind) state.wbProfileKind = sel.kind;
    if (!Array.isArray(state.wbProfileCustomPaths)) state.wbProfileCustomPaths = sel.customPaths;
    if (!Array.isArray(state.wbProfileCustomSpecs)) state.wbProfileCustomSpecs = sel.customSpecs;
  }
  if (!Array.isArray(state.wbProfileExtras)) state.wbProfileExtras = [];

  const qCard = mk('div', null, 'st-card st-wb-panel-card');
  const qHead = mk('div', null, 'st-wb-card-head');
  const cfgBadge = badge(
    pData.projectCheck?.configured
      ? `当前已配置：${humanizeProfileSpecList(pData.projectCheck.declaredSpecs)}`
      : '尚未初始化项目配置',
    pData.projectCheck?.configured ? 'emerald' : 'amber',
  );
  if (pData.projectCheck?.configured) {
    cfgBadge.title = (pData.projectCheck.declaredSpecs || []).join(' + ');
  }
  qHead.append(
    mk('h3', pData.projectCheck?.configured ? '调整项目画像、启用类型与自定义领域包' : '两步选定项目形态与阶段范围', 'st-wb-h3'),
    cfgBadge,
  );
  qCard.append(qHead, mk('p', '回答下方 2 个问题（或直接挂载仓库内自定义领域画像包），系统将自动组合生成匹配当前项目的目录规范、阶段清单与验收门禁。', 'st-muted-xs'));

  const sig = pData.stackSignals || opts?.snap?.profileContext?.stackSignals || null;
  const customCandidates = Array.isArray(pData.customPackCandidates) ? pData.customPackCandidates : [];
  const activeCustomPaths = Array.isArray(state.wbProfileCustomPaths) ? state.wbProfileCustomPaths : [];
  const activeCustomSpecs = Array.isArray(state.wbProfileCustomSpecs) ? state.wbProfileCustomSpecs : [];
  if (sig) {
    const facts = [];
    if (Array.isArray(sig.languages) && sig.languages.length > 0) facts.push(`语言栈：${sig.languages.join(' + ')}`);
    if (sig.hasPython) facts.push(`Python 测试 ${Number(sig.pythonTestCount || 0)} 个`);
    if (sig.hasWebUi) facts.push('含 Web 前端界面');
    if (customCandidates.length > 0) facts.push(`发现仓内自定义画像包 ${customCandidates.length} 个`);
    if (sig.hasJavaOrGlaf4) facts.push('检测到 Java 工程');
    if (facts.length > 0) {
      const factBar = mk('div', `自动探测到的仓库事实：${facts.join(' | ')}`, 'st-notice-banner is-info');
      factBar.setAttribute('data-testid', 'wb-profile-detected-facts');
      qCard.append(factBar);
    }
  }

  // 自定义领域画像包（profilePacks.customPaths）挂载区（发现候选包或已挂载时置顶紧随探测条，确保 1440×900 首屏可见）
  const customFold = mk('details', null, 'st-wb-subcard');
  customFold.setAttribute('data-testid', 'wb-custom-profile-packs');
  customFold.open = activeCustomPaths.length > 0 || customCandidates.length > 0;
  customFold.append(mk(
    'summary',
    `接入自定义领域画像包（已挂载 ${activeCustomPaths.length} 个${customCandidates.length > 0 ? ` / 仓内发现 ${customCandidates.length} 个` : ''}）`,
  ));
  customFold.append(mk('div', '支持挂载仓库内符合规范的自定义领域 JSON 配置文件（如课程研发、文档工程等），应用后自动写入项目配置。', 'st-muted-xs'));
  if (customCandidates.length > 0) {
    const candRow = mk('div', null, 'st-wb-chip-row');
    for (const cand of customCandidates) {
      const isMounted = activeCustomPaths.includes(cand.path);
      const defaultSpec = cand.id ? `${cand.id}:${cand.defaultTier || 'standard'}` : '';
      const lbl = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = isMounted;
      cb.disabled = !writable || !cand.valid;
      cb.setAttribute('data-testid', `wb-custom-pack-toggle-${cand.id || cand.path}`);
      cb.addEventListener('change', () => {
        const nextPaths = new Set(activeCustomPaths);
        const nextSpecs = new Set(activeCustomSpecs);
        if (cb.checked) {
          nextPaths.add(cand.path);
          if (defaultSpec) nextSpecs.add(defaultSpec);
        } else {
          nextPaths.delete(cand.path);
          for (const t of cand.tiers || []) nextSpecs.delete(t.spec);
          if (defaultSpec) nextSpecs.delete(defaultSpec);
        }
        state.wbProfileCustomPaths = [...nextPaths];
        state.wbProfileCustomSpecs = [...nextSpecs];
        if (state.wbProfileKind === 'custom-only' && state.wbProfileCustomSpecs.length === 0) {
          state.wbProfileKind = 'software-web';
        }
        opts.onComposeProfile?.();
      });
      lbl.append(cb, mk('span', cand.valid ? `${cand.title} (${cand.path})` : `${cand.path} [校验失败]`));
      candRow.append(lbl);
    }
    customFold.append(candRow);
  }
  const addCustomRow = mk('div', null, 'st-graph-controls');
  const customPathInp = mk('input', null, 'st-input');
  customPathInp.style.maxWidth = '320px';
  customPathInp.placeholder = '输入仓库内相对路径，如 packs/course-dev.json';
  customPathInp.value = state.wbProfileCustomPathInput || '';
  customPathInp.disabled = !writable;
  customPathInp.setAttribute('data-testid', 'wb-custom-pack-path-input');
  customPathInp.addEventListener('input', () => { state.wbProfileCustomPathInput = customPathInp.value; });
  const addCustomBtn = mk('button', '校验并挂载预览', 'st-btn st-btn-xs');
  addCustomBtn.type = 'button';
  addCustomBtn.disabled = !writable;
  addCustomBtn.setAttribute('data-testid', 'wb-custom-pack-add-btn');
  addCustomBtn.addEventListener('click', () => {
    const val = String(state.wbProfileCustomPathInput || '').trim();
    if (!val) return;
    state.wbProfileCustomPaths = [...new Set([...(state.wbProfileCustomPaths || []), val])];
    state.wbProfileCustomPathInput = '';
    opts.onComposeProfile?.();
  });
  addCustomRow.append(customPathInp, addCustomBtn);
  customFold.append(addCustomRow);
  if (customCandidates.length > 0 || activeCustomPaths.length > 0) {
    qCard.append(customFold);
  }

  qCard.append(mk('h4', q1.prompt, 'st-wb-h4'));
  const optGrid = mk('div', null, 'st-wb-qa-grid');
  for (const opt of q1.options || []) {
    const selected = state.wbProfileKind === opt.id;
    const btn = mk('button', null, `st-wb-qa-card${selected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.dataset.profileKind = opt.id;
    const specRaw = (opt.specs || []).join(' + ');
    const specHuman = humanizeProfileSpecList(opt.specs);
    btn.append(
      mk('div', opt.title, 'st-wb-qa-title'),
      mk('div', opt.summary, 'st-muted-xs'),
    );
    if (specHuman && specHuman !== opt.title) {
      const specTag = badge(specHuman, selected ? 'indigo' : 'zinc');
      specTag.dataset.spec = specRaw;
      specTag.title = specRaw;
      btn.append(specTag);
    }
    btn.addEventListener('click', () => {
      state.wbProfileKind = opt.id;
      state.wbProfileTypeOverrides = {};
      opts.onComposeProfile?.();
    });
    optGrid.append(btn);
  }
  qCard.append(optGrid);

  qCard.append(mk('h4', q2.prompt, 'st-wb-h4'));
  const extraRow = mk('div', null, 'st-wb-chip-row');
  for (const opt of q2.options || []) {
    const active = opt.id === 'none'
      ? state.wbProfileExtras.length === 0
      : state.wbProfileExtras.includes(opt.id);
    const b = mk('button', opt.title, `st-btn st-btn-xs${active ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.profileExtra = opt.id;
    b.addEventListener('click', () => {
      if (opt.id === 'none') {
        state.wbProfileExtras = [];
      } else {
        const next = new Set(state.wbProfileExtras);
        if (next.has(opt.id)) next.delete(opt.id);
        else next.add(opt.id);
        state.wbProfileExtras = [...next];
      }
      opts.onComposeProfile?.();
    });
    extraRow.append(b);
  }
  qCard.append(extraRow);
  if (customCandidates.length === 0 && activeCustomPaths.length === 0) {
    qCard.append(customFold);
  }
  wrap.append(qCard);

  const comp = state.wbProfileComposed;
  const customPackErrors = Array.isArray(comp?.customPackErrors) ? comp.customPackErrors : [];
  if (comp?.error || customPackErrors.length > 0) {
    const errSummary = mk('div', null, 'st-wb-inline-error');
    errSummary.setAttribute('role', 'alert');
    errSummary.tabIndex = -1;
    errSummary.setAttribute('data-testid', 'wb-profile-error-summary');
    const msgs = customPackErrors.length > 0
      ? customPackErrors.map(e => `[${e.code || 'ERROR'}] ${e.path ? `${e.path}: ` : ''}${e.message}`)
      : [comp.error];
    errSummary.append(mk('span', msgs.join(' | ')));
    if (activeCustomPaths.length > 0) {
      const clearCustomBtn = mk('button', '清空异常自定义路径并重试', 'st-btn st-btn-xs');
      clearCustomBtn.type = 'button';
      clearCustomBtn.setAttribute('data-testid', 'wb-custom-pack-clear-btn');
      clearCustomBtn.addEventListener('click', () => {
        state.wbProfileCustomPaths = [];
        state.wbProfileCustomSpecs = [];
        state.wbProfileCustomPathInput = '';
        if (state.wbProfileKind === 'custom-only') state.wbProfileKind = 'software-web';
        opts.onComposeProfile?.();
      });
      errSummary.append(clearCustomBtn);
    }
    wrap.append(errSummary);
  }
  if (comp?.composed) {
    const cCard = mk('div', null, 'st-card st-wb-panel-card');
    const cHead = mk('div', null, 'st-wb-card-head');
    const cTitle = mk('h3', `组合结果：${humanizeProfileSpecList(comp.specs)}`, 'st-wb-h3');
    cTitle.title = (comp.specs || []).join(' + ');
    cHead.append(
      cTitle,
      createStatusBadgeNode(doc, comp.composed.completeness?.complete ? '维度配置完备' : '维度存在缺口', comp.composed.completeness?.complete ? 'emerald' : 'amber', { withDot: true }),
    );
    cCard.append(cHead);

    // 4D 产物分解流水线
    const dimGrid = mk('div', null, 'st-wb-four-dims');
    for (const dim of comp.fourDimensions || []) {
      const dc = mk('div', null, 'st-wb-dim-card');
      dc.append(mk('div', dim.title, 'st-wb-dim-title'), mk('div', dim.subtitle, 'st-muted-xs'));
      const list = mk('ul', null, 'st-wb-mini-list');
      for (const n of dim.nodes || []) {
        const li = mk('li', `${n.required ? '[必需] ' : ''}${n.displayName}`);
        li.title = n.type || '';
        list.append(li);
      }
      if ((dim.nodes || []).length === 0) list.append(mk('li', '本维度暂无额外节点'));
      dc.append(list);
      dimGrid.append(dc);
    }
    cCard.append(dimGrid);

    // 绑定技能边界：去重后默认折起（Tier 3 技能绑定明细，避免 28 枚胶囊墙挤走底部确认栏）
    const bindings = comp.composed.skillBindings || {};
    const bindFold = mk('details', null, 'st-wb-yaml-fold');
    bindFold.setAttribute('data-testid', 'wb-profile-bindings-fold');
    const bindRow = mk('div', null, 'st-wb-chip-row');
    let omittedJavaCount = 0;
    let totalChipCount = 0;
    const seenBindKeys = new Set();
    for (const [surfaceKey, surfaceLabel] of [
      ['generate', '成稿'],
      ['deterministicCheck', '静态校验'],
      ['independentReview', '独立审阅'],
      ['test', '测试验证'],
      ['release', '发布门禁'],
    ]) {
      const items = bindings[surfaceKey] || [];
      for (const item of items) {
        const isNotApplicable = item.stackApplicable === false;
        const dedupKey = `${surfaceKey}|${item.skillFamily}|${isNotApplicable ? 'na' : (item.purpose || '')}`;
        if (seenBindKeys.has(dedupKey)) continue;
        seenBindKeys.add(dedupKey);
        totalChipCount += 1;
        if (isNotApplicable) omittedJavaCount += 1;
        const tone = isNotApplicable
          ? 'zinc'
          : (item.skillFamily === 'e2e-test' ? 'purple' : (item.skillFamily === 'skill-family-test' ? 'emerald' : 'indigo'));
        const chip = badge(
          `${surfaceLabel}: ${item.skillFamily}${isNotApplicable ? '（非本仓技术栈，不强制）' : (item.purpose ? ` (${item.purpose})` : '')}`,
          tone,
        );
        if (item.applicableNote) chip.title = item.applicableNote;
        bindRow.append(chip);
      }
    }
    bindFold.append(
      mk('summary', `查看自动绑定的技能分工边界（${totalChipCount} 项，展开）`),
      bindRow,
    );
    if (omittedJavaCount > 0) {
      const stackHint = mk('div', '提示：当前目录未检测到 Java/Maven/GLAF4 证据，glaf4-dev 仅保留上游包声明说明，不作为本仓必填项。', 'st-muted-xs');
      stackHint.setAttribute('data-testid', 'wb-profile-stack-hint');
      bindFold.append(stackHint);
    }

    const toggleableTypes = Array.isArray(comp.toggleableTypes) ? comp.toggleableTypes : [];
    const existingSpecsKey = Array.isArray(pData.projectCheck?.declaredSpecs)
      ? [...pData.projectCheck.declaredSpecs].sort().join('|')
      : '';
    const compSpecsKey = Array.isArray(comp.specs) ? [...comp.specs].sort().join('|') : '';
    const useExistingEnabledTypes = Boolean(
      pData.projectCheck?.configured
      && existingSpecsKey
      && existingSpecsKey === compSpecsKey
      && Array.isArray(opts?.snap?.profileContext?.enabledTypes),
    );
    const existingEnabledSet = useExistingEnabledTypes
      ? new Set(opts.snap.profileContext.enabledTypes)
      : null;
    const isToggleTypeChecked = item => {
      const overrides = state.wbProfileTypeOverrides && typeof state.wbProfileTypeOverrides === 'object'
        ? state.wbProfileTypeOverrides
        : {};
      if (Object.hasOwn(overrides, item.type)) return Boolean(overrides[item.type]);
      if (existingEnabledSet) return existingEnabledSet.has(item.type);
      return Boolean(item.defaultEnabled);
    };
    if (toggleableTypes.length > 0) {
      state.wbProfileTypeOverrides ??= {};
      const typeCard = mk('div', null, 'st-wb-subcard');
      typeCard.setAttribute('data-testid', 'wb-profile-type-matrix');
      typeCard.append(
        mk('h4', '本仓启用的制品类型（取消勾选将停用对应目录扫描）', 'st-wb-h4'),
      );
      const typeGrid = mk('div', null, 'st-wb-chip-row');
      for (const item of toggleableTypes) {
        const checked = isToggleTypeChecked(item);
        const lbl = mk('label', null, 'st-wb-check-label');
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = checked;
        cb.disabled = !writable;
        cb.dataset.profileType = item.type;
        cb.setAttribute('data-testid', `wb-profile-type-toggle-${item.type}`);
        cb.addEventListener('change', () => {
          state.wbProfileTypeOverrides = { ...(state.wbProfileTypeOverrides || {}), [item.type]: cb.checked };
          opts.onComposeProfile?.();
        });
        const typeTxt = mk('span', item.displayName);
        typeTxt.title = item.type || '';
        lbl.append(cb, typeTxt);
        typeGrid.append(lbl);
      }
      typeCard.append(typeGrid);
      cCard.append(typeCard);
    }

    const routing = comp.composed.surfaceTestRouting || {};
    const routingKeys = Object.keys(routing);
    if (routingKeys.length > 0) {
      const rtList = mk('div', null, 'st-wb-routing-list');
      for (const rk of routingKeys) {
        const names = [...new Set((routing[rk] || []).map(x => x.skillFamily).filter(Boolean))].join('、');
        rtList.append(mk('div', `• 运行面 [${rk}] → 由 ${names || '默认校验'} 负责`, 'st-muted-xs'));
      }
      bindFold.append(rtList);
    }
    cCard.append(bindFold);

    // YAML 预演默认收折（Tier 3 配置契约，L1 释放首屏空间让确认写入栏直达视口）
    const yamlFold = mk('details', null, 'st-wb-yaml-fold');
    yamlFold.setAttribute('data-testid', 'wb-profile-yaml-fold');
    yamlFold.append(
      mk('summary', '查看将写入的项目画像配置预览（展开）'),
      mk('pre', comp.projectProfileYamlPreview || '', 'st-wb-pre'),
    );
    cCard.append(yamlFold);

    const applyBar = mk('div', null, 'st-wb-hitl-bar');
    const chkWrap = mk('label', null, 'st-wb-check-label');
    const chk = mk('input');
    chk.type = 'checkbox';
    chk.id = 'st-wb-profile-hitl';
    chk.checked = Boolean(state.wbProfileHitl);
    chk.disabled = !writable;
    chk.addEventListener('change', () => {
      state.wbProfileHitl = chk.checked;
      onStateChange();
    });
    const hitlTxt = mk('span', '确认更新本项目画像配置并同步项目图谱规则');
    hitlTxt.title = '写入 artifact-profiles/project.yaml 并同步 artifact-graph.config.yaml 中的 profilePacks';
    chkWrap.append(chk, hitlTxt);

    const applyBtn = mk('button', state.wbProfileApplying ? '应用中…' : '应用项目画像', 'st-btn st-btn-emerald');
    applyBtn.type = 'button';
    applyBtn.id = 'st-wb-profile-apply-btn';
    applyBtn.disabled = !writable || !state.wbProfileHitl || Boolean(state.wbProfileApplying);
    applyBtn.addEventListener('click', async () => {
      state.wbProfileApplying = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const enabledTypes = [];
        const disabledTypes = [];
        for (const item of toggleableTypes) {
          const isOn = isToggleTypeChecked(item);
          if (isOn) enabledTypes.push(item.type);
          else disabledTypes.push(item.type);
        }
        const customPathsToApply = Array.isArray(state.wbProfileCustomPaths)
          ? [...new Set(state.wbProfileCustomPaths.map(s => String(s || '').trim()).filter(Boolean))]
          : [];
        const applied = await apiJson('/api/studio/workbench/profiles/apply', {
          method: 'POST',
          body: JSON.stringify({
            repo: repoId,
            specs: comp.specs,
            ...(customPathsToApply.length > 0 || (pData.declaredCustomPaths || []).length > 0
              ? { customPaths: customPathsToApply }
              : {}),
            ...(enabledTypes.length > 0 ? { enabledTypes } : {}),
            ...(disabledTypes.length > 0 ? { disabledTypes } : {}),
            csrfToken: csrf.token,
            hitlConfirmed: true,
          }),
        });
        opts.onProfileApplied?.();
        onToast?.(`已应用项目画像并切换至真实仓受控写入模式，已更新 ${(applied.updatedFiles || []).join('、')}`, { tone: 'emerald' });
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(err?.message || '应用画像失败', { tone: 'warn' });
      } finally {
        state.wbProfileApplying = false;
        onStateChange();
      }
    });
    applyBar.append(chkWrap, applyBtn);
    wrap.append(cCard, applyBar);
  }

  return wrap;
}

export function renderRemediationView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { writable = true, onStateChange, onOpenExecutionDrawer } = opts;

  const rem = state.wbRemediation;
  const wrap = mk('div', null, 'st-wb-section-stack');
  if (!rem) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在对当前仓库运行多维度体检（rollout 矩阵 + 图谱校验 + 版本锁审计）…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const sum = rem.summary || {};
  const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
  const addKpi = (lbl, val, sub, tone) => {
    const c = mk('div', null, 'st-card st-lc-kpi-card');
    c.append(mk('div', lbl, 'st-muted-xs'), mk('div', val, 'st-lc-kpi-val st-tabular'), badge(sub, tone));
    kpiStrip.append(c);
  };
  addKpi('项目画像类型', rem.archetypeLabel || rem.archetype || '技能族工程', rem.repoName || '', 'indigo');
  addKpi('自举就绪列数', `${sum.verifiedColumns ?? 0}/${sum.applicableColumns ?? 7}`, '全量 7 列自动核验', (sum.verifiedColumns ?? 0) >= 5 ? 'emerald' : 'amber');
  addKpi('有序整改队列', `${sum.totalSteps ?? 0} 步`, `待处理 ${sum.pendingSteps ?? 0} | 待核销 ${sum.partialSteps ?? 0}`, (sum.totalSteps ?? 0) === 0 ? 'emerald' : 'indigo');
  addKpi('静态校验 / 锁阻断', `${sum.blockingValidateErrors ?? 0} / ${sum.blockingLockIssues ?? 0}`, 'validate 与 version-lock 实时诊断', ((sum.blockingValidateErrors ?? 0) + (sum.blockingLockIssues ?? 0)) > 0 ? 'rose' : 'emerald');
  wrap.append(kpiStrip);

  const steps = rem.steps || [];
  if (steps.length === 0) {
    const doneCard = mk('div', null, 'st-card st-wb-panel-card');
    doneCard.append(
      mk('h3', '当前仓库全部整改项均已达标', 'st-wb-h3'),
      mk('p', '7 列规范检查、图谱校验与版本锁均处于健康状态，可以直接在切片看板观察各需求交付状态。', 'st-muted-xs'),
    );
    wrap.append(doneCard);
    return wrap;
  }

  const list = mk('div', null, 'st-wb-rem-list');
  for (const step of steps) {
    const card = mk('div', null, 'st-card st-wb-rem-card');
    card.dataset.remediationId = step.id;
    const head = mk('div', null, 'st-wb-card-head');
    const left = mk('div', null, 'st-graph-controls');
    left.append(
      badge(`第 ${step.stepNumber} 步`, 'indigo'),
      badge(step.priority || 'P1', step.priority === 'P0' ? 'rose' : 'zinc'),
      mk('h4', step.title, 'st-wb-h4'),
    );
    head.append(
      left,
      badge(`点亮：${step.lightsUpColumn} → ${stripUiEmoji(step.lightsUpLabel)}`, step.status === 'partial' ? 'amber' : 'indigo'),
    );
    card.append(head);

    const infoGrid = mk('div', null, 'st-wb-rem-grid');
    const b1 = mk('div', null, 'st-wb-subcard');
    b1.append(mk('strong', '为什么要做'), mk('p', step.why, 'st-muted-xs'));
    const b2 = mk('div', null, 'st-wb-subcard');
    b2.append(mk('strong', '智能体协助方式'), mk('p', step.howAiHelps, 'st-muted-xs'));
    infoGrid.append(b1, b2);
    card.append(infoGrid);

    const foot = mk('div', null, 'st-wb-action-bar');
    if (step.actionId && typeof onOpenExecutionDrawer === 'function') {
      const execBtn = mk('button', '在执行抽屉运行', 'st-btn st-btn-emerald st-btn-xs');
      execBtn.type = 'button';
      execBtn.dataset.remediationAction = step.actionId;
      execBtn.addEventListener('click', () => onOpenExecutionDrawer({
        actionId: step.actionId,
        idePrompt: step.idePrompt,
      }));
      foot.append(execBtn);
    }
    if (step.entryJump) {
      const jumpBtn = mk('button', step.entryJump === 'profiles' ? '前往入口 ② 画像选型' : '前往入口 ① 草稿逆推', 'st-btn st-btn-xs');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => {
        state.wbEntry = step.entryJump;
        onStateChange();
      });
      foot.append(jumpBtn);
    }
    if (writable) {
      const dispatchBtn = mk('button', '拉起协作会话处理', 'st-btn st-btn-xs');
      dispatchBtn.type = 'button';
      dispatchBtn.setAttribute('data-dispatch', 'exec');
      dispatchBtn.addEventListener('click', () => {
        const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
        if (typeof targetWin?.dispatchEvent === 'function') {
          const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
          if (typeof EvCtor === 'function') {
            targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
              detail: {
                dispatchTier: 'exec',
                prompt: step.idePrompt || `请协助整改：${step.title || '当前待办项'}`,
                title: `整改：${step.title || '存量体检项'}`,
              },
            }));
          }
        }
      });
      foot.append(dispatchBtn);
    } else {
      foot.append(mk('span', '只读模式下仅可查看诊断详情，取消只读后可直接派发智能体处理。', 'st-muted-xs'));
    }
    card.append(foot);

    list.append(card);
  }
  wrap.append(list);
  return wrap;
}
