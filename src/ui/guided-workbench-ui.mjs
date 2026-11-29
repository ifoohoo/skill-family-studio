// @feature STU009
// @scenario S-014

function createDomHelpers(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', extraCls = '') => mk(
    'span',
    text,
    `st-badge st-badge-${tone}${extraCls ? ` ${extraCls}` : ''}`,
  );
  const label = (text, htmlFor) => {
    const l = mk('label', text, 'st-wb-field-label');
    if (htmlFor) l.setAttribute('for', htmlFor);
    return l;
  };
  return { mk, badge, label };
}

const SLICE_COL_ORDER = [
  { id: 'story_req', title: '诉求与故事' },
  { id: 'scenario_design', title: '场景与设计' },
  { id: 'impl_skill', title: '实现与技能' },
  { id: 'test_receipt', title: '测试与收据' },
  { id: 'review_lock', title: '独立审阅锁' },
];

const ENTRY_TABS = [
  { id: 'sop-reverse', label: '① 对话/SOP 逆推', desc: '粘贴探索对话或选中现有 SKILL.md，一键拆成需求、故事与 GWT 场景' },
  { id: 'profiles', label: '② 问答式画像选型', desc: '回答 2 个大白话问题，自动拼装 4D 产物清单并应用项目画像' },
  { id: 'remediation', label: '③ 存量体检与整改队列', desc: '按依赖顺序列出“为什么要做 / AI 怎么帮 / 点亮哪一格”，一键在抽屉执行' },
  { id: 'slices', label: '🧩 切片×工序看板与语义分流', desc: '查看每个需求切片的全周期状态，一键识别纯润色免重审改动' },
];

function formatRepoMdOptions(snap) {
  const nodes = snap?.nodes || [];
  const candidates = nodes
    .filter(n => n.path && (n.path.endsWith('.md') || n.path.endsWith('SKILL.md')))
    .map(n => n.path);
  return [...new Set(candidates)].sort();
}

function renderSopReverseView(doc, state, opts) {
  const { mk, badge, label } = createDomHelpers(doc);
  const { repoId, snap, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  if (!state.wbSopInputMode) state.wbSopInputMode = 'paste';
  if (state.wbSopRawMarkdown === undefined) {
    state.wbSopRawMarkdown = '# 新功能探索对话草稿\n\n作为技能族维护者，我希望在控制台里粘贴草稿就能自动拆出需求与验收场景，以便减少手工建表负担。\n\n1. 粘贴自然语言讨论或 SOP 步骤清单\n2. 预览逆推出来的需求、故事和 GWT 场景\n3. 确认后写入 artifacts/ 目录\n\n注意：不得绕过人工确认直接覆盖已有需求文档。';
  }
  if (!state.wbSopCandidateId) state.wbSopCandidateId = 'ORIG-CAND-001';
  if (!state.wbSopReqId) state.wbSopReqId = 'REQ-CAND-001';

  const wrap = mk('div', null, 'st-wb-section-stack');

  const formCard = mk('div', null, 'st-card st-wb-panel-card');
  const head = mk('div', null, 'st-wb-card-head');
  head.append(
    mk('h3', '入口 ①：从探索对话或初始 SOP 草稿逆推需求与故事', 'st-wb-h3'),
    badge('user-story · sop-reverse', 'indigo'),
  );
  formCard.append(head, mk('p', '不需要懂任何字段名。粘贴一段对话记录、操作草稿，或直接选中仓库里现有的 SKILL.md，先零写入预演结构化结果。', 'st-muted-xs'));

  const modeRow = mk('div', null, 'st-wb-segmented');
  for (const [mKey, mLbl] of [['paste', '粘贴对话 / SOP 草稿文本'], ['repo_file', '读取仓库已有 Markdown / SKILL.md']]) {
    const b = mk('button', mLbl, `st-btn st-btn-xs${state.wbSopInputMode === mKey ? ' is-active' : ''}`);
    b.type = 'button';
    b.dataset.wbSopMode = mKey;
    b.addEventListener('click', () => {
      state.wbSopInputMode = mKey;
      onStateChange();
    });
    modeRow.append(b);
  }
  formCard.append(modeRow);

  const grid = mk('div', null, 'st-wb-form-grid');
  if (state.wbSopInputMode === 'repo_file') {
    const fileField = mk('div', null, 'st-wb-field');
    fileField.append(label('选择仓库内文件（如 skills/**/SKILL.md 或 docs/*.md）', 'st-wb-sop-file'));
    const mdFiles = formatRepoMdOptions(snap);
    if (!state.wbSopInputPath && mdFiles.length > 0) state.wbSopInputPath = mdFiles[0];
    const inp = mk('input', null, 'st-input');
    inp.id = 'st-wb-sop-file';
    inp.type = 'text';
    inp.value = state.wbSopInputPath || '';
    inp.placeholder = '例如 skills/skill-family-studio/SKILL.md';
    inp.addEventListener('input', () => { state.wbSopInputPath = inp.value; });
    fileField.append(inp);
    if (mdFiles.length > 0) {
      const quickRow = mk('div', null, 'st-wb-chip-row');
      for (const fPath of mdFiles.slice(0, 6)) {
        const chip = mk('button', fPath, 'st-btn st-btn-xs');
        chip.type = 'button';
        chip.addEventListener('click', () => {
          state.wbSopInputPath = fPath;
          onStateChange();
        });
        quickRow.append(chip);
      }
      fileField.append(quickRow);
    }
    grid.append(fileField);
  } else {
    const textField = mk('div', null, 'st-wb-field st-wb-field-wide');
    textField.append(label('探索对话记录或 SOP 操作步骤草稿', 'st-wb-sop-text'));
    const ta = mk('textarea', null, 'st-textarea st-wb-textarea');
    ta.id = 'st-wb-sop-text';
    ta.rows = 7;
    ta.value = state.wbSopRawMarkdown || '';
    ta.addEventListener('input', () => { state.wbSopRawMarkdown = ta.value; });
    textField.append(ta);
    grid.append(textField);
  }

  const idField1 = mk('div', null, 'st-wb-field');
  idField1.append(label('故事原件编号 (Candidate ID)', 'st-wb-orig-id'));
  const origInp = mk('input', null, 'st-input');
  origInp.id = 'st-wb-orig-id';
  origInp.value = state.wbSopCandidateId;
  origInp.addEventListener('input', () => { state.wbSopCandidateId = origInp.value; });
  idField1.append(origInp);

  const idField2 = mk('div', null, 'st-wb-field');
  idField2.append(label('候选需求编号 (REQ ID)', 'st-wb-req-id'));
  const reqInp = mk('input', null, 'st-input');
  reqInp.id = 'st-wb-req-id';
  reqInp.value = state.wbSopReqId;
  reqInp.addEventListener('input', () => { state.wbSopReqId = reqInp.value; });
  idField2.append(reqInp);

  grid.append(idField1, idField2);
  formCard.append(grid);

  const actions = mk('div', null, 'st-wb-action-bar');
  const previewBtn = mk('button', state.wbSopLoading ? '正在逆推解析…' : '🔍 零写入逆推预演', 'st-btn st-btn-primary');
  previewBtn.type = 'button';
  previewBtn.id = 'st-wb-sop-preview-btn';
  previewBtn.disabled = Boolean(state.wbSopLoading);
  previewBtn.addEventListener('click', async () => {
    state.wbSopLoading = true;
    state.wbSopError = null;
    onStateChange();
    try {
      const payload = {
        repo: repoId,
        candidateId: state.wbSopCandidateId,
        reqId: state.wbSopReqId,
        writeToRepo: false,
      };
      if (state.wbSopInputMode === 'repo_file') payload.inputPath = state.wbSopInputPath;
      else payload.rawMarkdown = state.wbSopRawMarkdown;
      const res = await apiJson('/api/studio/workbench/sop-reverse', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.wbSopPreview = res;
      state.wbSopHitl = false;
      onToast?.('✓ 已完成零写入逆推预演，请核对下方候选内容', { tone: 'emerald' });
    } catch (err) {
      state.wbSopError = err?.message || '逆推解析失败';
      onToast?.(state.wbSopError, { tone: 'warn' });
    } finally {
      state.wbSopLoading = false;
      onStateChange();
    }
  });
  actions.append(previewBtn);
  formCard.append(actions);

  if (state.wbSopError) {
    formCard.append(mk('div', state.wbSopError, 'st-wb-inline-error'));
  }
  wrap.append(formCard);

  if (state.wbSopPreview) {
    const pv = state.wbSopPreview;
    const pvCard = mk('div', null, 'st-card st-wb-panel-card');
    const pvHead = mk('div', null, 'st-wb-card-head');
    pvHead.append(
      mk('h3', `预演结果：${pv.title || '候选制品'}`, 'st-wb-h3'),
      badge(`引擎：${pv.engine}`, pv.engine?.includes('sop-reverse') ? 'emerald' : 'indigo'),
      badge(pv.validation?.ok ? '✓ Schema 校验通过' : '⚠ 待补全', pv.validation?.ok ? 'emerald' : 'amber'),
    );
    pvCard.append(pvHead);

    const cols = mk('div', null, 'st-wb-three-cols');
    const c1 = mk('div', null, 'st-wb-subcard');
    c1.append(mk('h4', '1. 原始需求候选 (requirements.candidate.md)', 'st-wb-h4'));
    const pre1 = mk('pre', pv.requirementMarkdown || '', 'st-wb-pre');
    c1.append(pre1);

    const c2 = mk('div', null, 'st-wb-subcard');
    c2.append(mk('h4', '2. 用户故事 (角色 · 行动 · 价值)', 'st-wb-h4'));
    for (const us of pv.userStories || []) {
      const uBox = mk('div', null, 'st-wb-story-item');
      uBox.append(
        mk('strong', `${us.id} · ${us.title}`),
        mk('div', `角色：${us.role}`, 'st-wb-kv-line'),
        mk('div', `行动：${us.action}`, 'st-wb-kv-line'),
        mk('div', `价值：${us.value}`, 'st-wb-kv-line'),
      );
      if (us.acceptanceCriteria?.length > 0) {
        const ul = mk('ul', null, 'st-wb-mini-list');
        for (const ac of us.acceptanceCriteria) ul.append(mk('li', ac));
        uBox.append(ul);
      }
      c2.append(uBox);
    }
    if ((pv.openQuestions || []).length > 0) {
      const oq = mk('div', null, 'st-wb-open-q');
      oq.append(mk('strong', '待确认问题'));
      for (const q of pv.openQuestions) oq.append(mk('div', `• ${q}`, 'st-muted-xs'));
      c2.append(oq);
    }

    const c3 = mk('div', null, 'st-wb-subcard');
    c3.append(mk('h4', '3. Given-When-Then 验收场景', 'st-wb-h4'));
    c3.append(mk('pre', pv.scenariosMarkdown || '', 'st-wb-pre'));

    cols.append(c1, c2, c3);
    pvCard.append(cols);

    const writeBar = mk('div', null, 'st-wb-hitl-bar');
    const chkWrap = mk('label', null, 'st-wb-check-label');
    const chk = mk('input');
    chk.type = 'checkbox';
    chk.id = 'st-wb-sop-hitl';
    chk.checked = Boolean(state.wbSopHitl);
    chk.disabled = !writable;
    chk.addEventListener('change', () => {
      state.wbSopHitl = chk.checked;
      onStateChange();
    });
    chkWrap.append(chk, mk('span', '我已审阅上述逆推内容，确认安全写入当前仓库 artifacts/user-stories/ 子目录'));

    const writeBtn = mk('button', '💾 确认写入 artifacts/', 'st-btn st-btn-emerald');
    writeBtn.type = 'button';
    writeBtn.id = 'st-wb-sop-write-btn';
    writeBtn.disabled = !writable || !state.wbSopHitl || Boolean(state.wbSopWriting);
    writeBtn.addEventListener('click', async () => {
      state.wbSopWriting = true;
      onStateChange();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
        const payload = {
          repo: repoId,
          candidateId: state.wbSopCandidateId,
          reqId: state.wbSopReqId,
          writeToRepo: true,
          csrfToken: csrf.token,
          hitlConfirmed: true,
        };
        if (state.wbSopInputMode === 'repo_file') payload.inputPath = state.wbSopInputPath;
        else payload.rawMarkdown = state.wbSopRawMarkdown;
        const written = await apiJson('/api/studio/workbench/sop-reverse', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.wbSopPreview = written;
        onToast?.(`✓ 已写入 ${(written.writtenPaths || []).length} 份候选文件到 artifacts/`, { tone: 'emerald' });
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(err?.message || '写入失败', { tone: 'warn' });
      } finally {
        state.wbSopWriting = false;
        onStateChange();
      }
    });
    writeBar.append(chkWrap, writeBtn);
    if ((pv.writtenPaths || []).length > 0) {
      writeBar.append(badge(`已写入 ${pv.writtenPaths.join(' · ')}`, 'emerald'));
    }
    pvCard.append(writeBar);
    wrap.append(pvCard);
  }

  return wrap;
}

function renderProfilesQaView(doc, state, opts) {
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

  if (!state.wbProfileKind) state.wbProfileKind = 'hybrid-skill-web';
  if (!Array.isArray(state.wbProfileExtras)) state.wbProfileExtras = [];

  const qCard = mk('div', null, 'st-card st-wb-panel-card');
  const qHead = mk('div', null, 'st-wb-card-head');
  qHead.append(
    mk('h3', '入口 ②：问答式项目画像选型与正向 4D 分解', 'st-wb-h3'),
    badge(pData.projectCheck?.configured ? `当前已配置：${(pData.projectCheck.declaredSpecs || []).join(' + ')}` : '当前未配置 profilePacks', pData.projectCheck?.configured ? 'emerald' : 'amber'),
  );
  qCard.append(qHead, mk('p', '回答下方 2 个普通人也能看懂的问题，系统直接调用 artifact-graph@1.3.0 组合出 4D 产物清单、测试技能分工与验收门禁。', 'st-muted-xs'));

  qCard.append(mk('h4', q1.prompt, 'st-wb-h4'));
  const optGrid = mk('div', null, 'st-wb-qa-grid');
  for (const opt of q1.options || []) {
    const selected = state.wbProfileKind === opt.id;
    const btn = mk('button', null, `st-wb-qa-card${selected ? ' is-selected' : ''}`);
    btn.type = 'button';
    btn.dataset.profileKind = opt.id;
    btn.append(
      mk('div', opt.title, 'st-wb-qa-title'),
      mk('div', opt.summary, 'st-muted-xs'),
      badge((opt.specs || []).join(' + '), selected ? 'indigo' : 'zinc'),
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
    cHead.append(
      mk('h3', `组合结果：${(comp.specs || []).join(' + ')}`, 'st-wb-h3'),
      badge(comp.composed.completeness?.complete ? '✓ 4D 认识论维度完备' : '⚠ 维度存在缺口', comp.composed.completeness?.complete ? 'emerald' : 'amber'),
    );
    cCard.append(cHead);

    // 4D 产物分解流水线
    const dimGrid = mk('div', null, 'st-wb-four-dims');
    for (const dim of comp.fourDimensions || []) {
      const dc = mk('div', null, 'st-wb-dim-card');
      dc.append(mk('div', dim.title, 'st-wb-dim-title'), mk('div', dim.subtitle, 'st-muted-xs'));
      const list = mk('ul', null, 'st-wb-mini-list');
      for (const n of dim.nodes || []) {
        list.append(mk('li', `${n.required ? '★ ' : ''}${n.displayName} (${n.type})`));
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

    const applyBtn = mk('button', state.wbProfileApplying ? '应用中…' : '✨ 应用项目画像', 'st-btn st-btn-primary');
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
        onToast?.(`✓ 已应用项目画像并更新 ${(applied.updatedFiles || []).join('、')}`, { tone: 'emerald' });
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

function renderRemediationView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange, onOpenExecutionDrawer, onCopyText } = opts;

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
  addKpi('有序整改队列', `${sum.totalSteps ?? 0} 步`, `待处理 ${sum.pendingSteps ?? 0} · 待核销 ${sum.partialSteps ?? 0}`, (sum.totalSteps ?? 0) === 0 ? 'emerald' : 'indigo');
  addKpi('静态校验 / 锁阻断', `${sum.blockingValidateErrors ?? 0} / ${sum.blockingLockIssues ?? 0}`, 'validate 与 version-lock 实时诊断', ((sum.blockingValidateErrors ?? 0) + (sum.blockingLockIssues ?? 0)) > 0 ? 'rose' : 'emerald');
  wrap.append(kpiStrip);

  const steps = rem.steps || [];
  if (steps.length === 0) {
    const doneCard = mk('div', null, 'st-card st-wb-panel-card');
    doneCard.append(
      mk('h3', '🎉 当前仓库全部整改项均已达标', 'st-wb-h3'),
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
      badge(`点亮：${step.lightsUpColumn} → ${step.lightsUpLabel}`, step.status === 'partial' ? 'amber' : 'indigo'),
    );
    card.append(head);

    const infoGrid = mk('div', null, 'st-wb-rem-grid');
    const b1 = mk('div', null, 'st-wb-subcard');
    b1.append(mk('strong', '为什么要做'), mk('p', step.why, 'st-muted-xs'));
    const b2 = mk('div', null, 'st-wb-subcard');
    b2.append(mk('strong', 'AI 怎么帮你做'), mk('p', step.howAiHelps, 'st-muted-xs'));
    infoGrid.append(b1, b2);
    card.append(infoGrid);

    const foot = mk('div', null, 'st-wb-action-bar');
    if (step.actionId && typeof onOpenExecutionDrawer === 'function') {
      const execBtn = mk('button', '⚡ 在执行抽屉运行', 'st-btn st-btn-primary st-btn-xs');
      execBtn.type = 'button';
      execBtn.dataset.remediationAction = step.actionId;
      execBtn.addEventListener('click', () => onOpenExecutionDrawer({
        actionId: step.actionId,
        idePrompt: step.idePrompt,
      }));
      foot.append(execBtn);
    }
    if (step.entryJump) {
      const jumpBtn = mk('button', step.entryJump === 'profiles' ? '↗ 前往入口 ② 画像选型' : '↗ 前往入口 ① 草稿逆推', 'st-btn st-btn-xs');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => {
        state.wbEntry = step.entryJump;
        onStateChange();
      });
      foot.append(jumpBtn);
    }
    const copyBtn = mk('button', '📋 复制等价宿主提示词（AGY / DSH）', 'st-btn st-btn-xs');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => onCopyText?.(step.idePrompt, copyBtn));
    foot.append(copyBtn);
    card.append(foot);

    list.append(card);
  }
  wrap.append(list);
  return wrap;
}

function renderSlicesBoardView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange, onOpenExecutionDrawer } = opts;

  const board = state.wbSlicesBoard;
  const wrap = mk('div', null, 'st-wb-section-stack');
  if (!board) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在扫描子需求切片与仓库变更分流状态…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  // 1. 语义变更分流体检条
  const triage = board.triage || {};
  const tSum = triage.summary || {};
  const tFiles = Array.isArray(triage.files) ? triage.files : [];
  const cosmeticCount = tSum.cosmeticProseCount ?? tFiles.filter(f => f.classification === 'cosmetic_prose').length;
  const substantiveTotal = (tSum.substantiveSemanticCount ?? tFiles.filter(f => f.classification === 'substantive_semantic').length)
    + (tSum.structuralRelationCount ?? tFiles.filter(f => f.classification === 'structural_relation').length);
  const totalChanged = Math.max(Number(tSum.totalChangedFiles ?? 0), tFiles.length, cosmeticCount + substantiveTotal);
  const triageCard = mk('div', null, 'st-card st-wb-panel-card');
  const tHead = mk('div', null, 'st-wb-card-head');
  const tLeft = mk('div', null, 'st-graph-controls');
  tLeft.append(
    mk('h3', '语义变更分流体检 (artifact-graph triage)', 'st-wb-h3'),
    badge(`工作区变更 ${totalChanged} 项`, 'zinc'),
    badge(`🟢 纯润色免重审 ${cosmeticCount}`, cosmeticCount > 0 ? 'emerald' : 'zinc'),
    badge(`🟠 实质变更待同步 ${substantiveTotal}`, substantiveTotal > 0 ? 'amber' : 'zinc'),
  );
  tHead.append(tLeft);

  if (Boolean(board.canOneClickRefresh) && typeof onOpenExecutionDrawer === 'function') {
    const refreshBtn = mk('button', '🟢 润色免重审·一键刷锁', 'st-btn st-btn-emerald st-btn-xs');
    refreshBtn.type = 'button';
    refreshBtn.id = 'st-wb-cosmetic-refresh-btn';
    refreshBtn.addEventListener('click', () => onOpenExecutionDrawer({
      actionId: 'version_lock_refresh',
    }));
    tHead.append(refreshBtn);
  } else if (cosmeticCount > 0 && substantiveTotal > 0) {
    tHead.append(badge('先完成实质语义/结构变更的下游同步与复审后再刷锁', 'amber'));
  }
  triageCard.append(tHead);

  if (tFiles.length > 0) {
    const fileList = mk('div', null, 'st-wb-triage-list');
    for (const f of tFiles.slice(0, 8)) {
      const row = mk('div', null, 'st-wb-triage-row');
      row.append(
        badge(f.statusBadge || f.classification, f.classification === 'cosmetic_prose' ? 'emerald' : 'amber'),
        mk('code', f.filePath, 'st-inline-code'),
        mk('span', (f.reasons || []).join('；'), 'st-muted-xs'),
      );
      if ((f.downstreamSyncRequired || []).length > 0) {
        row.append(badge(`波及下游 ${f.downstreamSyncRequired.map(d => d.code || d.uid).join('、')}`, 'amber'));
      }
      fileList.append(row);
    }
    triageCard.append(fileList);
  } else {
    triageCard.append(mk('p', triage.available ? '当前工作区无未提交变更，所有制品图谱处于静态同步基线。' : (triage.error || '暂无变更分流记录。'), 'st-muted-xs'));
  }
  wrap.append(triageCard);

  // 2. 二维看板：子需求切片 × 5 大全周期工序
  const tableCard = mk('div', null, 'st-card st-wb-panel-card');
  const bHead = mk('div', null, 'st-wb-card-head');
  const legend = mk('div', null, 'st-graph-controls');
  for (const st of Object.values(board.states || {})) {
    legend.append(badge(`${st.dot} ${st.label.replace(/^[^\u4e00-\u9fff]+/, '')}`, st.tone));
  }
  bHead.append(
    mk('h3', `二维切片看板：子需求切片 × 全周期工序 (${(board.slices || []).length} 个切片)`, 'st-wb-h3'),
    legend,
  );
  tableCard.append(bHead);

  const scroll = mk('div', null, 'st-table-wrap');
  const tbl = mk('table', null, 'st-table st-wb-slice-table');
  tbl.dataset.role = 'slices-board-table';
  const thead = mk('thead');
  const htr = mk('tr');
  htr.append(mk('th', '子需求 / 特性切片'));
  for (const col of board.columns || SLICE_COL_ORDER) {
    htr.append(mk('th', col.title));
  }
  thead.append(htr);

  const tbody = mk('tbody');
  const slices = board.slices || [];
  if (slices.length === 0) {
    const tr = mk('tr');
    const td = mk('td', '当前仓库尚未发现 REQ-* 或 FEAT/STU* 节点。可通过「入口 ① SOP 草稿逆推」或「入口 ② 问答式画像选型」生成。', 'st-muted-xs');
    td.colSpan = 6;
    tr.append(td);
    tbody.append(tr);
  } else {
    for (const sl of slices) {
      const tr = mk('tr');
      tr.dataset.sliceCode = sl.code;
      const tdName = mk('td');
      const nameTop = mk('div', null, 'st-graph-controls');
      nameTop.append(
        mk('code', sl.code, 'st-inline-code'),
        badge(sl.overallMeta?.label || sl.overallState, sl.overallMeta?.tone || 'zinc'),
      );
      tdName.append(nameTop, mk('div', sl.title, 'st-muted-xs'));
      tr.append(tdName);

      for (const col of board.columns || SLICE_COL_ORDER) {
        const cell = sl.cells?.[col.id];
        const td = mk('td');
        const btn = mk('button', cell?.label || '⚪ 规划中', `st-wb-slice-cell is-${cell?.state || 'planned'}`);
        btn.type = 'button';
        btn.dataset.sliceCell = `${sl.code}:${col.id}`;
        btn.addEventListener('click', () => {
          state.wbSelectedSliceCell = { slice: sl, col, cell };
          onStateChange();
        });
        td.append(btn);
        tr.append(td);
      }
      tbody.append(tr);
    }
  }
  tbl.append(thead, tbody);
  scroll.append(tbl);
  tableCard.append(scroll);

  if (state.wbSelectedSliceCell) {
    const { slice, col, cell } = state.wbSelectedSliceCell;
    const det = mk('div', null, 'st-wb-subcard');
    det.append(
      mk('strong', `🔎 切片明细：${slice.code} × ${col.title} · ${cell?.label || ''}`),
      mk('p', cell?.detail || '', 'st-muted-xs'),
    );
    if ((cell?.paths || []).length > 0) {
      const pRow = mk('div', null, 'st-wb-chip-row');
      for (const p of cell.paths) pRow.append(mk('code', p, 'st-inline-code'));
      det.append(pRow);
    }
    tableCard.append(det);
  }
  wrap.append(tableCard);
  return wrap;
}

export function mountGuidedWorkbenchPanel(host, opts = {}) {
  const {
    doc = document,
    state,
    onStateChange = () => {},
    onRefreshWorkbench = null,
    onOpenExecutionDrawer = null,
  } = opts;
  const { mk, badge } = createDomHelpers(doc);
  host.replaceChildren();

  if (!state.wbEntry) state.wbEntry = 'sop-reverse';

  const shell = mk('div', null, 'st-wb-shell');

  // Hero Header
  const hero = mk('div', null, 'st-card st-wb-hero');
  const hLeft = mk('div');
  const hTitleRow = mk('div', null, 'st-graph-controls');
  hTitleRow.append(
    badge('单窗闭环向导', 'indigo'),
    mk('h2', '🚀 零经验引导向导（单窗闭环）', 'st-wb-hero-title'),
  );
  hLeft.append(
    hTitleRow,
    mk('p', '无需记忆文件路径或命令参数：从对话/SOP 草稿逆推、2 问画像选型或存量体检队列任选入口，在同窗口完成执行与双检。', 'st-muted-xs'),
  );
  const hRight = mk('div', null, 'st-graph-controls');
  if (typeof onRefreshWorkbench === 'function') {
    const refBtn = mk('button', '🔄 刷新向导数据', 'st-btn');
    refBtn.type = 'button';
    refBtn.addEventListener('click', () => onRefreshWorkbench());
    hRight.append(refBtn);
  }
  if (typeof onOpenExecutionDrawer === 'function') {
    const drwBtn = mk('button', '⚡ 打开工序执行抽屉', 'st-btn st-btn-primary');
    drwBtn.type = 'button';
    drwBtn.id = 'st-wb-open-drawer-btn';
    drwBtn.addEventListener('click', () => onOpenExecutionDrawer({ actionId: state.execActionId || 'artifact_validate' }));
    hRight.append(drwBtn);
  }
  hero.append(hLeft, hRight);
  shell.append(hero);

  // Entry Nav Strip
  const nav = mk('div', null, 'st-wb-entry-nav');
  for (const tab of ENTRY_TABS) {
    const active = state.wbEntry === tab.id;
    const btn = mk('button', null, `st-wb-entry-btn${active ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.dataset.wbEntry = tab.id;
    btn.append(
      mk('div', tab.label, 'st-wb-entry-title'),
      mk('div', tab.desc, 'st-muted-xs'),
    );
    btn.addEventListener('click', () => {
      state.wbEntry = tab.id;
      onStateChange();
    });
    nav.append(btn);
  }
  shell.append(nav);

  if (state.wbEntry === 'profiles') {
    shell.append(renderProfilesQaView(doc, state, opts));
  } else if (state.wbEntry === 'remediation') {
    shell.append(renderRemediationView(doc, state, opts));
  } else if (state.wbEntry === 'slices') {
    shell.append(renderSlicesBoardView(doc, state, opts));
  } else {
    shell.append(renderSopReverseView(doc, state, opts));
  }

  host.append(shell);
}

const DRAWER_ACTION_META = [
  { id: 'artifact_validate', label: '图谱与链接校验 (artifact-graph validate)', idePrompt: '请在当前仓库根目录运行 `npx artifact-graph validate --root .`，逐条修复图谱结构或注解问题。' },
  { id: 'version_lock_refresh', label: '刷新追溯版本锁 (version-lock refresh)', idePrompt: '请在当前仓库根目录运行 `npx artifact-graph version-lock refresh --changed-only --worktree --root . && npx artifact-graph version-lock audit --root . --strict-missing-lock`。' },
  { id: 'semantic_triage', label: '语义变更分流体检 (semantic triage)', idePrompt: '请在当前仓库运行 `npx artifact-graph triage --root .`，对纯润色改动自动刷锁，对实质语义改动同步下游规格与测试。' },
  { id: 'sft_validate_plan', label: '测试方案与收据核验 (sft-test-plan / sft-runs)', idePrompt: '请调用 `skill-family-test` 核验当前仓库的 `artifacts/tests/sft-test-plan.json` 与 `sft-runs.json` 证据摘要。' },
  { id: 'sop_reverse_preview', label: 'SOP 草稿逆推预演 (sop-reverse)', idePrompt: '请调用 `user-story` 的 `sop-reverse.mjs` 将当前对话或草稿逆推为规范化的需求、用户故事与 GWT 场景剧本。' },
  { id: 'dsh_headless_trial', label: '无头隔离沙箱最小样例试跑 (DSH/ACP)', idePrompt: '请在隔离临时沙箱调用 `skill-family-execution-driver` 执行最小样例试跑并核对 SessionTraceBundle 封存摘要。' },
];

function findDrawerIdePrompt(actionId) {
  return DRAWER_ACTION_META.find(a => a.id === actionId)?.idePrompt || '';
}

export function mountExecutionDrawer(drawerHost, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    writable = true,
    apiJson,
    onStateChange = () => {},
    onCopyText = null,
    onRefreshRepo = null,
    onToast = null,
  } = opts;
  const { mk, badge, label } = createDomHelpers(doc);

  drawerHost.hidden = !state.execDrawerOpen;
  if (!state.execDrawerOpen) {
    drawerHost.replaceChildren();
    return;
  }

  if (!state.execActionId) state.execActionId = 'artifact_validate';
  if (!Array.isArray(state.execLogs)) state.execLogs = [];

  drawerHost.replaceChildren();
  const aside = mk('aside', null, 'st-exec-drawer-panel');
  aside.setAttribute('role', 'dialog');
  aside.setAttribute('aria-label', '工序执行与首轮双检抽屉');

  const head = mk('div', null, 'st-exec-drawer-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    mk('h2', '⚡ 工序执行与首轮双检抽屉', 'st-wb-h3'),
    badge(
      state.execStatus === 'running' ? '🔵 执行中' : (state.execStatus === 'succeeded' ? '🟢 已通过' : (state.execStatus === 'failed' ? '🔴 未通过' : '⚪ 待确认')),
      state.execStatus === 'running' ? 'indigo' : (state.execStatus === 'succeeded' ? 'emerald' : (state.execStatus === 'failed' ? 'rose' : 'zinc')),
    ),
  );
  const closeBtn = mk('button', '收起 ✕', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.id = 'st-exec-drawer-close';
  closeBtn.addEventListener('click', () => {
    state.execDrawerOpen = false;
    onStateChange();
  });
  head.append(titleWrap, closeBtn);
  aside.append(head);

  const actionBox = mk('div', null, 'st-wb-field');
  actionBox.append(label('选择受控白名单工序（严禁任意命令注入）', 'st-exec-action-select'));
  const sel = mk('select', null, 'st-select');
  sel.id = 'st-exec-action-select';
  for (const act of DRAWER_ACTION_META) {
    const o = mk('option', act.label);
    o.value = act.id;
    if (act.id === state.execActionId) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    state.execActionId = sel.value;
    state.execHitl = false;
    state.execIdePrompt = findDrawerIdePrompt(sel.value);
    if (state.execStatus !== 'running') {
      state.execStatus = 'idle';
      state.execLogs = [];
      state.execDeterministic = null;
      state.execIndependentReview = null;
    }
    onStateChange();
  });
  actionBox.append(sel);
  aside.append(actionBox);

  const hitlBar = mk('div', null, 'st-wb-hitl-bar');
  const chkWrap = mk('label', null, 'st-wb-check-label');
  const chk = mk('input');
  chk.type = 'checkbox';
  chk.id = 'st-exec-hitl';
  chk.checked = Boolean(state.execHitl);
  chk.disabled = !writable || state.execStatus === 'running';
  chk.addEventListener('change', () => {
    state.execHitl = chk.checked;
    onStateChange();
  });
  chkWrap.append(chk, mk('span', '我已确认启动上述受控白名单工序（校验一次性 CSRF 令牌）'));

  const runBtn = mk('button', state.execStatus === 'running' ? '流式执行中…' : '▶ 确认并执行', 'st-btn st-btn-primary');
  runBtn.type = 'button';
  runBtn.id = 'st-exec-run-btn';
  runBtn.disabled = !writable || !state.execHitl || state.execStatus === 'running';
  runBtn.addEventListener('click', async () => {
    state.execStatus = 'running';
    state.execLogs = ['正在申请一次性 CSRF 令牌并启动受控工序…\n'];
    state.execDeterministic = { status: 'running', label: '🔵 确定性校验器运行中…', detail: '' };
    state.execIndependentReview = { status: 'checking', label: '🔵 待核对独立审阅收据…', detail: '' };
    onStateChange();
    try {
      const csrf = await apiJson('/api/studio/driver/csrf', { headers: { 'X-Studio-Request': '1' } });
      const started = await apiJson('/api/studio/execution/run', {
        method: 'POST',
        body: JSON.stringify({
          repo: repoId,
          actionId: state.execActionId,
          csrfToken: csrf.token,
          hitlConfirmed: true,
        }),
      });
      state.execJobId = started.jobId;
      state.execIdePrompt = started.idePrompt;
      if (typeof EventSource !== 'undefined') {
        if (state._execSse) { try { state._execSse.close(); } catch {} }
        const es = new EventSource(started.streamUrl);
        state._execSse = es;
        es.addEventListener('stdout', ev => {
          const d = JSON.parse(ev.data || '{}');
          if (d.text) state.execLogs.push(d.text);
          onStateChange();
        });
        es.addEventListener('stderr', ev => {
          const d = JSON.parse(ev.data || '{}');
          if (d.text) state.execLogs.push(`[stderr] ${d.text}`);
          onStateChange();
        });
        es.addEventListener('dual_check', ev => {
          const d = JSON.parse(ev.data || '{}');
          state.execDeterministic = d.deterministicCheck || state.execDeterministic;
          state.execIndependentReview = d.independentReview || state.execIndependentReview;
          onStateChange();
        });
        es.addEventListener('done', async ev => {
          const d = JSON.parse(ev.data || '{}');
          state.execStatus = d.status || 'succeeded';
          state.execDeterministic = d.deterministicCheck || state.execDeterministic;
          state.execIndependentReview = d.independentReview || state.execIndependentReview;
          es.close();
          state._execSse = null;
          onStateChange();
          if (state.execStatus === 'succeeded') {
            onToast?.(`✓ ${d.summary || '工序执行完成'}`, { tone: 'emerald' });
            await onRefreshRepo?.();
          } else {
            onToast?.(d.summary || '工序校验未通过', { tone: 'warn' });
          }
        });
        es.onerror = () => {
          if (state.execStatus === 'running') state.execStatus = 'failed';
          es.close();
          state._execSse = null;
          onStateChange();
        };
      }
    } catch (err) {
      state.execStatus = 'failed';
      state.execLogs.push(`[error] ${err?.message || '启动失败'}\n`);
      onToast?.(err?.message || '启动失败', { tone: 'warn' });
      onStateChange();
    }
  });
  hitlBar.append(chkWrap, runBtn);
  aside.append(hitlBar);

  // AI 双检状态卡片
  const dualStrip = mk('div', null, 'st-wb-dual-check');
  const dc1 = mk('div', null, 'st-wb-subcard');
  const d1 = state.execDeterministic || { label: '⚪ 待运行', detail: '将运行确定性脚本或图谱校验器' };
  dc1.append(
    mk('div', '① 确定性校验器', 'st-muted-xs'),
    badge(d1.label, d1.status === 'passed' ? 'emerald' : (d1.status === 'failed' ? 'rose' : (d1.status === 'running' ? 'indigo' : 'zinc'))),
    mk('div', d1.detail || '', 'st-muted-xs'),
  );
  const dc2 = mk('div', null, 'st-wb-subcard');
  const d2 = state.execIndependentReview || { label: '⚪ 待核对', detail: '独立只读审阅收据不得由执行者自签' };
  dc2.append(
    mk('div', '② 独立只读审阅收据状态', 'st-muted-xs'),
    badge(d2.label, d2.status === 'aligned' ? 'emerald' : (d2.status === 'needs_review' ? 'amber' : 'indigo')),
    mk('div', d2.detail || '', 'st-muted-xs'),
  );
  dualStrip.append(dc1, dc2);
  aside.append(dualStrip);

  // 实时日志终端
  const logCard = mk('div', null, 'st-wb-log-wrap');
  logCard.append(mk('div', '实时流式执行日志 (SSE stdout / stderr)', 'st-muted-xs'));
  const pre = mk('pre', state.execLogs.length > 0 ? state.execLogs.join('') : '等待确认后启动流式输出…', 'st-exec-log');
  logCard.append(pre);
  aside.append(logCard);

  // 底部 IDE 等价提示词复制
  const footer = mk('div', null, 'st-wb-action-bar');
  const fallbackPrompt = findDrawerIdePrompt(state.execActionId)
    || '请在当前仓库对选中问题执行等价宿主动作（如 artifact-graph validate / version-lock refresh / 独立只读审阅）。';
  const copyPromptBtn = mk('button', '📋 复制等价宿主提示词（AGY / DSH）', 'st-btn');
  copyPromptBtn.type = 'button';
  copyPromptBtn.id = 'st-exec-copy-prompt-btn';
  copyPromptBtn.addEventListener('click', () => onCopyText?.(state.execIdePrompt || fallbackPrompt, copyPromptBtn));
  footer.append(copyPromptBtn);
  aside.append(footer);

  drawerHost.append(aside);
}
