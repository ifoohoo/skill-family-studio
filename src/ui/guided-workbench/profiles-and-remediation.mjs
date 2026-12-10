// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 入口 ②（问答式画像选型）与入口 ③（存量体检与有序整改队列）视图模块。
 */

import { createStatusBadgeNode, stripUiEmoji } from '../tri-shell-state.mjs';
import { createDomHelpers, humanizeProfileSpecList } from './shared.mjs';

export function renderProfilesQaView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { repoId, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const pData = state.wbProfilesData;
  const wrap = mk('div', null, 'st-wb-section-stack');

  if (!pData) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在读取 artifact-graph@1.3.0 内置项目画像包与当前仓库状态…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const questions = pData.questions || [];
  const q1 = questions[0] || { prompt: '问题 1：你在做什么项目？', options: [] };
  const q2 = questions[1] || { prompt: '问题 2：是否需要叠加额外的运行端或治理能力？', options: [] };

  if (!state.wbProfileKind) {
    state.wbProfileKind = opts?.snap?.configStatus === 'unconfigured' ? 'software-web' : 'hybrid-skill-web';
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
    mk('h3', '两步选定项目形态与阶段范围', 'st-wb-h3'),
    cfgBadge,
  );
  qCard.append(qHead, mk('p', '回答下方 2 个问题，系统将自动组合生成匹配当前项目的目录规范、阶段清单与验收门禁。', 'st-muted-xs'));

  qCard.append(mk('h4', q1.prompt, 'st-wb-h4'));
  const optGrid = mk('div', null, 'st-wb-qa-grid');
  for (const opt of q1.options || []) {
    const selected = state.wbProfileKind === opt.id;
    const btn = mk('button', null, `st-wb-qa-card${selected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.dataset.profileKind = opt.id;
    const specRaw = (opt.specs || []).join(' + ');
    const specTag = badge(humanizeProfileSpecList(opt.specs), selected ? 'indigo' : 'zinc');
    specTag.dataset.spec = specRaw;
    specTag.title = specRaw;
    btn.append(
      mk('div', opt.title, 'st-wb-qa-title'),
      mk('div', opt.summary, 'st-muted-xs'),
      specTag,
    );
    btn.addEventListener('click', () => {
      state.wbProfileKind = opt.id;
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
  wrap.append(qCard);

  const comp = state.wbProfileComposed;
  if (comp?.error) {
    wrap.append(mk('div', comp.error, 'st-wb-inline-error'));
  } else if (comp?.composed) {
    const cCard = mk('div', null, 'st-card st-wb-panel-card');
    const cHead = mk('div', null, 'st-wb-card-head');
    const cTitle = mk('h3', `组合结果：${humanizeProfileSpecList(comp.specs)}`, 'st-wb-h3');
    cTitle.title = (comp.specs || []).join(' + ');
    cHead.append(
      cTitle,
      createStatusBadgeNode(doc, comp.composed.completeness?.complete ? '4D 维度完备' : '维度存在缺口', comp.composed.completeness?.complete ? 'emerald' : 'amber', { withDot: true }),
    );
    cCard.append(cHead);

    // 4D 产物分解流水线
    const dimGrid = mk('div', null, 'st-wb-four-dims');
    for (const dim of comp.fourDimensions || []) {
      const dc = mk('div', null, 'st-wb-dim-card');
      dc.append(mk('div', dim.title, 'st-wb-dim-title'), mk('div', dim.subtitle, 'st-muted-xs'));
      const list = mk('ul', null, 'st-wb-mini-list');
      for (const n of dim.nodes || []) {
        list.append(mk('li', `${n.required ? '[必需] ' : ''}${n.displayName} (${n.type})`));
      }
      if ((dim.nodes || []).length === 0) list.append(mk('li', '本维度暂无额外节点'));
      dc.append(list);
      dimGrid.append(dc);
    }
    cCard.append(dimGrid);

    // 绑定技能边界：明确隔离 skill-family-test 与 e2e-test
    const bindings = comp.composed.skillBindings || {};
    const bindCard = mk('div', null, 'st-wb-subcard');
    bindCard.append(mk('h4', '自动绑定的技能分工边界（测试分层清晰隔离）', 'st-wb-h4'));
    const bindRow = mk('div', null, 'st-wb-chip-row');
    for (const [surfaceKey, surfaceLabel] of [
      ['generate', '成稿'],
      ['deterministicCheck', '静态校验'],
      ['independentReview', '独立审阅'],
      ['test', '测试验证'],
      ['release', '发布门禁'],
    ]) {
      const items = bindings[surfaceKey] || [];
      for (const item of items) {
        const tone = item.skillFamily === 'e2e-test' ? 'purple' : (item.skillFamily === 'skill-family-test' ? 'emerald' : 'indigo');
        bindRow.append(badge(`${surfaceLabel}: ${item.skillFamily}${item.purpose ? ` (${item.purpose})` : ''}`, tone));
      }
    }
    bindCard.append(bindRow);

    const routing = comp.composed.surfaceTestRouting || {};
    const routingKeys = Object.keys(routing);
    if (routingKeys.length > 0) {
      const rtList = mk('div', null, 'st-wb-routing-list');
      for (const rk of routingKeys) {
        const names = [...new Set((routing[rk] || []).map(x => x.skillFamily).filter(Boolean))].join('、');
        rtList.append(mk('div', `• 运行面 [${rk}] → 由 ${names || '默认校验'} 负责`, 'st-muted-xs'));
      }
      bindCard.append(rtList);
    }
    cCard.append(bindCard);

    // YAML 预演与 HITL 落盘
    cCard.append(mk('h4', '将生成/更新的 artifact-profiles/project.yaml 预览', 'st-wb-h4'));
    cCard.append(mk('pre', comp.projectProfileYamlPreview || '', 'st-wb-pre'));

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
    chkWrap.append(chk, mk('span', '确认写入 artifact-profiles/project.yaml 并同步 artifact-graph.config.yaml 中的 profilePacks'));

    const applyBtn = mk('button', state.wbProfileApplying ? '应用中…' : '应用项目画像', 'st-btn st-btn-emerald');
    applyBtn.type = 'button';
    applyBtn.id = 'st-wb-profile-apply-btn';
    applyBtn.disabled = !writable || !state.wbProfileHitl || Boolean(state.wbProfileApplying);
    applyBtn.addEventListener('click', async () => {
      state.wbProfileApplying = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const applied = await apiJson('/api/studio/workbench/profiles/apply', {
          method: 'POST',
          body: JSON.stringify({
            repo: repoId,
            specs: comp.specs,
            csrfToken: csrf.token,
            hitlConfirmed: true,
          }),
        });
        onToast?.(`已应用项目画像并更新 ${(applied.updatedFiles || []).join('、')}`, { tone: 'emerald' });
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(err?.message || '应用画像失败', { tone: 'warn' });
      } finally {
        state.wbProfileApplying = false;
        onStateChange();
      }
    });
    applyBar.append(chkWrap, applyBtn);
    cCard.append(applyBar);
    wrap.append(cCard);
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
