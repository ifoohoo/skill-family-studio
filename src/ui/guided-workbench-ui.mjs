// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import {
  computeDisambiguatedLabels,
  extractPathDisambiguator,
  formatEntityHoverTooltip,
  humanizeDocumentBaseTitle,
} from '../human-semantic-summary.mjs';
import { preserveScrollAndFocus } from './dom-preserve.mjs';
import {
  createStatusBadgeNode,
  stripUiEmoji,
} from './tri-shell-state.mjs';

function createDomHelpers(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', extraCls = '') => {
    const node = createStatusBadgeNode(doc, text, tone);
    if (extraCls) node.className += ` ${extraCls}`;
    return node;
  };
  const label = (text, htmlFor) => {
    const l = mk('label', text, 'st-wb-field-label');
    if (htmlFor) l.setAttribute('for', htmlFor);
    return l;
  };
  return { mk, badge, label };
}

const SLICE_COL_ACTION_MAP = Object.freeze({
  story_req: 'sop_reverse_preview',
  scenario_design: 'artifact_validate',
  impl_skill: 'semantic_triage',
  test_receipt: 'sft_validate_plan',
  review_lock: 'version_lock_refresh',
});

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
  { id: 'slices', label: '模块拆分进度与变更影响', desc: '查看每个需求模块的拆分推进状态，一键识别纯文字润色可免重审的改动' },
];

function formatRepoMdOptions(snap) {
  const nodes = snap?.nodes || [];
  const candidates = nodes
    .filter(n => n.path && (n.path.endsWith('.md') || n.path.endsWith('SKILL.md')))
    .map(n => n.path);
  return [...new Set(candidates)].sort();
}

function humanizeProfileSpec(spec) {
  const map = {
    'software-engineering:web': '通用 Web 与数据工程',
    'software-engineering:cli': '命令行与脚本库',
    'skill-family:L1': '轻量单技能包',
    'skill-family:L2': '完整技能族工程',
    'portfolio-governance:standard': '多仓统筹与生态治理',
  };
  return map[String(spec || '').trim()] || String(spec || '').trim();
}

function humanizeProfileSpecList(specs) {
  return (Array.isArray(specs) ? specs : []).map(humanizeProfileSpec).filter(Boolean).join(' + ');
}

export function renderSopReverseView(doc, state, opts) {
  const { mk, badge, label } = createDomHelpers(doc);
  const { repoId, snap, writable, apiJson, onStateChange, onRefreshRepo, onToast } = opts;

  const repoMdFiles = formatRepoMdOptions(snap);
  if (!state.wbSopInputMode) {
    state.wbSopInputMode = repoMdFiles.length > 0 ? 'repo_file' : 'paste';
  }
  if (state.wbSopRawMarkdown === undefined) {
    state.wbSopRawMarkdown = '# 业务规则与需求草稿示例\n\n我希望把现有业务制度与历史审核案例整理成一套可复用的自动初筛工具，便于日常快速核查并复核异常。\n\n1. 说明要核查的输入材料与必检红线条款\n2. 列出典型放行、预警与拦截案例\n3. 预览整理出的需求清单，确认后再写入项目目录\n\n注意：涉及关键金额、比例或审批红线时须保留人工确认。';
  }
  if (!state.wbSopCandidateId) state.wbSopCandidateId = 'ORIG-CAND-001';
  if (!state.wbSopReqId) state.wbSopReqId = 'REQ-CAND-001';

  const wrap = mk('div', null, 'st-wb-section-stack');

  const formCard = mk('div', null, 'st-card st-wb-panel-card');
  const head = mk('div', null, 'st-wb-card-head');
  const sopTag = badge('文档提取预演', 'indigo');
  sopTag.title = 'user-story / sop-reverse';
  head.append(
    mk('h3', '从业务文档或操作草稿提取需求', 'st-wb-h3'),
    sopTag,
  );
  formCard.append(head, mk('p', '不需要懂任何字段名。可直接选择当前目录已有文档，或粘贴一段讨论记录与操作步骤，先零写入预演提取结果。', 'st-muted-xs'));

  const modeRow = mk('div', null, 'st-wb-segmented');
  for (const [mKey, mLbl] of [['repo_file', '读取当前目录已有文档'], ['paste', '粘贴对话或操作草稿']]) {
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
  const previewBtn = mk('button', state.wbSopLoading ? '正在逆推解析…' : '零写入逆推预演', 'st-btn st-btn-emerald');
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
      onToast?.('已完成零写入逆推预演，请核对下方候选内容', { tone: 'emerald' });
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
      createStatusBadgeNode(doc, pv.validation?.ok ? '校验通过' : '待补全', pv.validation?.ok ? 'emerald' : 'amber', { withDot: true }),
    );
    pvCard.append(pvHead);

    const cols = mk('div', null, 'st-wb-three-cols');
    const c1 = mk('div', null, 'st-wb-subcard');
    c1.append(mk('h4', '1. 原始需求候选 (requirements.candidate.md)', 'st-wb-h4'));
    const pre1 = mk('pre', pv.requirementMarkdown || '', 'st-wb-pre');
    c1.append(pre1);

    const c2 = mk('div', null, 'st-wb-subcard');
    c2.append(mk('h4', '2. 用户故事 (角色 / 行动 / 价值)', 'st-wb-h4'));
    for (const us of pv.userStories || []) {
      const uBox = mk('div', null, 'st-wb-story-item');
      uBox.append(
        mk('strong', `${us.id} | ${us.title}`),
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

    const writeBtn = mk('button', '确认写入 artifacts/', 'st-btn st-btn-emerald');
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
        onToast?.(`已写入 ${(written.writtenPaths || []).length} 份候选文件到 artifacts/`, { tone: 'emerald' });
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
      writeBar.append(badge(`已写入 ${pv.writtenPaths.join('、')}`, 'emerald'));
    }
    pvCard.append(writeBar);
    wrap.append(pvCard);
  }

  return wrap;
}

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
        if (typeof onOpenExecutionDrawer === 'function' && step.actionId) {
          onOpenExecutionDrawer({ actionId: step.actionId, idePrompt: step.idePrompt });
          return;
        }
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

function classifySliceCellMeta(cell, boardStates = {}) {
  const rawState = String(cell?.state || cell?.status || cell?.code || 'planned').trim();
  const stLower = rawState.toLowerCase();
  const cleanLabel = stripUiEmoji(
    String(cell?.label || boardStates?.[rawState]?.label || boardStates?.[stLower]?.label || '').trim(),
  );

  if (stLower === 'blocked' || /blocked|阻塞|阻断/i.test(rawState) || /阻塞|阻断/.test(cleanLabel)) {
    return {
      bucketKey: 'blocked',
      stateClass: 'blocked',
      isAnomaly: true,
      isDanger: true,
      glyph: '⊘',
      shortLabel: '阻塞',
      humanLabel: cleanLabel || '已阻塞',
      tone: 'rose',
    };
  }
  if (stLower === 'failed' || stLower === 'error' || /failed|error/i.test(rawState) || /失败|未通过|异常/.test(cleanLabel)) {
    return {
      bucketKey: 'failed',
      stateClass: 'failed',
      isAnomaly: true,
      isDanger: true,
      glyph: '✕',
      shortLabel: '失败',
      humanLabel: cleanLabel || '未通过',
      tone: 'rose',
    };
  }
  if (
    stLower === 'changes_requested'
    || stLower === 'rejected'
    || stLower === 'rework'
    || /changes_requested|rejected|rework/i.test(rawState)
    || /需修改|需改|驳回|退回/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'changes_requested',
      stateClass: 'changes_requested',
      isAnomaly: true,
      isDanger: false,
      glyph: '△',
      shortLabel: '需改',
      humanLabel: cleanLabel || '需修改',
      tone: 'amber',
    };
  }
  if (
    stLower === 'verified'
    || stLower === 'aligned'
    || stLower === 'approved'
    || stLower === 'passed'
    || /已核验|已通过|已对齐/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'verified',
      stateClass: 'verified',
      isAnomaly: false,
      isDanger: false,
      glyph: '✓',
      shortLabel: '',
      humanLabel: cleanLabel || '已核验',
      tone: 'emerald',
    };
  }
  if (
    stLower === 'needs_sync'
    || stLower === 'stale'
    || stLower === 'drifted'
    || /upstream_design_changed|downstream_design_evolved|needs_sync/i.test(rawState)
    || /待增量同步|待同步|漂移/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'needs_sync',
      stateClass: 'needs_sync',
      isAnomaly: false,
      isDanger: false,
      glyph: '↻',
      shortLabel: '',
      humanLabel: cleanLabel || '待增量同步',
      tone: 'amber',
    };
  }
  if (
    stLower === 'pending_review'
    || stLower === 'reviewing'
    || stLower === 'needs_review'
    || /pending_review|needs_review/i.test(rawState)
    || /待复审|待审阅|审阅中/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'pending_review',
      stateClass: 'pending_review',
      isAnomaly: false,
      isDanger: false,
      glyph: '◇',
      shortLabel: '',
      humanLabel: cleanLabel || '待复审',
      tone: 'purple',
    };
  }
  if (
    stLower === 'in_progress'
    || stLower === 'active'
    || stLower === 'running'
    || /进行中|推进中|运行中/.test(cleanLabel)
  ) {
    return {
      bucketKey: 'in_progress',
      stateClass: 'in_progress',
      isAnomaly: false,
      isDanger: false,
      glyph: '◐',
      shortLabel: '',
      humanLabel: cleanLabel || '进行中',
      tone: 'indigo',
    };
  }
  return {
    bucketKey: 'planned',
    stateClass: 'planned',
    isAnomaly: false,
    isDanger: false,
    glyph: '○',
    shortLabel: '',
    humanLabel: cleanLabel || '规划中',
    tone: 'zinc',
  };
}

function renderSliceGlyphLegend(mk) {
  const legendBar = mk('div', null, 'st-wb-slice-glyph-legend');
  for (const [glyph, lbl, tone] of [
    ['○', '规划中', 'zinc'],
    ['◐', '进行中', 'indigo'],
    ['◇', '待复审', 'purple'],
    ['✓', '已核验', 'emerald'],
    ['↻', '待同步', 'amber'],
  ]) {
    const item = mk('span', null, 'st-wb-glyph-legend-item');
    const gEl = mk('span', glyph, 'st-slice-glyph');
    gEl.dataset.glyphTone = tone;
    gEl.setAttribute('data-glyph-tone', tone);
    gEl.setAttribute('aria-hidden', 'true');
    item.append(gEl, mk('span', ` ${lbl}`));
    legendBar.append(item);
  }
  return legendBar;
}

export function renderSlicesBoardView(doc, state, opts = {}) {
  const { mk, badge } = createDomHelpers(doc);
  const { onStateChange = () => {}, onOpenExecutionDrawer } = opts;

  const board = state.wbSlicesBoard;
  const wrap = mk('div', null, 'st-wb-section-stack');
  if (!board) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在扫描模块拆分进度与变更影响…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  // 1. 语义变更分流体检条（Tier 3 默认折叠于切片看板下方，保留全部校验按钮与统计信息）
  const triage = board.triage || {};
  const tSum = triage.summary || {};
  const tFiles = Array.isArray(triage.files) ? triage.files : [];
  const cosmeticCount = tSum.cosmeticProseCount ?? tFiles.filter(f => f.classification === 'cosmetic_prose').length;
  const substantiveTotal = (tSum.substantiveSemanticCount ?? tFiles.filter(f => f.classification === 'substantive_semantic').length)
    + (tSum.structuralRelationCount ?? tFiles.filter(f => f.classification === 'structural_relation').length);
  const totalChanged = Math.max(Number(tSum.totalChangedFiles ?? 0), tFiles.length, cosmeticCount + substantiveTotal);
  const triageCard = mk('div', null, 'st-wb-triage-inner');
  const tHead = mk('div', null, 'st-wb-card-head');
  const tLeft = mk('div', null, 'st-graph-controls');
  tLeft.append(
    mk('h3', '语义变更分流体检', 'st-wb-h3'),
    badge(`工作区变更 ${totalChanged} 项`, 'zinc'),
    createStatusBadgeNode(doc, `纯润色免重审 ${cosmeticCount}`, cosmeticCount > 0 ? 'emerald' : 'zinc', { withDot: true }),
    createStatusBadgeNode(doc, `实质变更待同步 ${substantiveTotal}`, substantiveTotal > 0 ? 'amber' : 'zinc', { withDot: true }),
  );
  tHead.append(tLeft);

  if (Boolean(board.canOneClickRefresh) && typeof onOpenExecutionDrawer === 'function') {
    const refreshBtn = mk('button', '润色免重审：一键刷锁', 'st-btn st-btn-emerald st-btn-xs');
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
    const triageDisambig = computeDisambiguatedLabels(tFiles.slice(0, 8), {
      getTitle: f => f.displayTitle || humanizeDocumentBaseTitle(f.filePath || '', ''),
      getId: f => f.filePath,
      getContextHint: f => extractPathDisambiguator(f.filePath || '', f.filePath),
    });
    tFiles.slice(0, 8).forEach((f, fIdx) => {
      const dLbl = triageDisambig[fIdx];
      const fTitle = dLbl?.title || f.displayTitle || humanizeDocumentBaseTitle(f.filePath || '', '');
      const whyWhat = f.changeWhyAndWhat || (f.reasons || []).join('；');
      const row = mk('div', null, 'st-wb-triage-row');
      row.dataset.filePath = f.filePath || '';
      row.title = formatEntityHoverTooltip({
        title: fTitle,
        path: f.filePath || '',
        extra: whyWhat,
      });
      const titleWrap = mk('span');
      const titleStrong = mk('strong', fTitle, 'st-primary-title');
      titleStrong.dataset.fullLabel = dLbl?.fullLabel || fTitle;
      titleStrong.setAttribute('data-full-label', dLbl?.fullLabel || fTitle);
      titleWrap.append(titleStrong);
      if (dLbl?.isColliding && dLbl.disambigSuffix) {
        const disHint = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
        disHint.dataset.disambig = '1';
        titleWrap.append(disHint);
      }
      row.append(
        createStatusBadgeNode(doc, stripUiEmoji(f.statusBadge || (f.classification === 'cosmetic_prose' ? '纯润色免重审' : '待增量同步')), f.classification === 'cosmetic_prose' ? 'emerald' : 'amber', { withDot: true }),
        titleWrap,
        mk('span', whyWhat, 'st-muted-xs'),
      );
      const downItems = Array.isArray(f.downstreamSyncItems) && f.downstreamSyncItems.length > 0
        ? f.downstreamSyncItems
        : (f.downstreamSyncRequired || []).map(d => ({
          uid: d.uid || '',
          code: d.code || '',
          path: d.path || '',
          title: humanizeDocumentBaseTitle(d.path || '', d.title || '') || d.code || d.uid || '',
        }));
      if (downItems.length > 0) {
        const downLabel = downItems.map(d => d.title || d.code || d.uid).filter(Boolean).join('、');
        const downBadge = badge(`波及下游：${downLabel}`, 'amber');
        downBadge.dataset.downstreamCodes = downItems.map(d => d.code || d.uid).filter(Boolean).join(',');
        downBadge.title = downItems
          .map(d => formatEntityHoverTooltip({ title: d.title, id: d.code || d.uid, path: d.path }))
          .filter(Boolean)
          .join('\n---\n');
        downBadge.style.whiteSpace = 'normal';
        downBadge.style.maxWidth = '100%';
        downBadge.style.overflowWrap = 'anywhere';
        row.append(downBadge);
      }
      fileList.append(row);
    });
    triageCard.append(fileList);
  } else {
    triageCard.append(mk('p', triage.available ? '当前工作区无未提交变更，所有制品图谱处于静态同步基线。' : (triage.error || '暂无变更分流记录。'), 'st-muted-xs'));
  }

  // 2. 二维看板（Tier 2 主角）：功能与需求切片 × 5 大全周期工序（符号优先 + >=80% 同态聚合横幅）
  const cols = Array.isArray(board.columns) && board.columns.length > 0 ? board.columns : SLICE_COL_ORDER;
  const slices = Array.isArray(board.slices) ? board.slices : [];
  const sliceDisambig = slices.length > 0
    ? computeDisambiguatedLabels(slices, {
        getTitle: sl => sl.displayTitle || humanizeDocumentBaseTitle(sl.path || '', sl.title || '') || sl.title || sl.code || sl.sliceId,
        getId: sl => sl.code || sl.uid || sl.sliceId,
        getContextHint: sl => extractPathDisambiguator(sl.path || '', sl.code || sl.sliceId),
      })
    : [];

  const totalCells = slices.length * cols.length;
  const bucketCounts = new Map();
  const bucketLabelFreq = new Map();
  let firstSyncOrActionCell = null;
  let fallbackFirstCell = null;

  slices.forEach((sl, slIdx) => {
    const dLbl = sliceDisambig[slIdx];
    const humanTitle = dLbl?.title || sl.displayTitle || sl.title || sl.code || sl.sliceId || '';
    for (const col of cols) {
      const cell = sl.cells?.[col.id];
      const meta = classifySliceCellMeta(cell, board.states);
      bucketCounts.set(meta.bucketKey, (bucketCounts.get(meta.bucketKey) || 0) + 1);
      if (!bucketLabelFreq.has(meta.bucketKey)) bucketLabelFreq.set(meta.bucketKey, new Map());
      const lMap = bucketLabelFreq.get(meta.bucketKey);
      lMap.set(meta.humanLabel, (lMap.get(meta.humanLabel) || 0) + 1);

      const cand = { slice: sl, humanTitle, col, cell, meta };
      if (!fallbackFirstCell) fallbackFirstCell = cand;
      if (!firstSyncOrActionCell && (meta.isAnomaly || meta.bucketKey === 'needs_sync' || meta.bucketKey === 'pending_review')) {
        firstSyncOrActionCell = cand;
      }
    }
  });

  let dominantBucket = null;
  let dominantCount = 0;
  for (const [bKey, cnt] of bucketCounts.entries()) {
    if (cnt > dominantCount) {
      dominantBucket = bKey;
      dominantCount = cnt;
    }
  }
  const isUniformDominant = slices.length >= 2 && totalCells > 0 && (dominantCount / totalCells) >= 0.8;
  let dominantHumanLabel = '规划中';
  if (dominantBucket && bucketLabelFreq.has(dominantBucket)) {
    let bestCnt = -1;
    for (const [lbl, cnt] of bucketLabelFreq.get(dominantBucket).entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        dominantHumanLabel = lbl;
      }
    }
  }

  const tableCard = mk('div', null, 'st-card st-wb-panel-card');
  const bHead = mk('div', null, 'st-wb-card-head');
  const headRight = mk('div', null, 'st-graph-controls');
  if (!isUniformDominant) {
    headRight.append(renderSliceGlyphLegend(mk));
  }
  if (!state._wbSliceHintDismissed) {
    headRight.append(mk('span', '点击任意单元格可拉起单道工序抽屉', 'st-muted-xs st-wb-slice-hint'));
  }
  bHead.append(
    mk('h3', `模块拆分进度与变更影响 (${slices.length} 项)`, 'st-wb-h3'),
    headRight,
  );
  tableCard.append(bHead);

  if (isUniformDominant) {
    const aggBanner = mk('div', null, 'st-wb-slice-agg-banner');
    aggBanner.setAttribute('data-testid', 'slices-uniform-state-banner');
    const ratioNote = dominantCount < totalCells ? `（${dominantCount}/${totalCells} 格）` : '';
    aggBanner.append(
      mk('span', `${slices.length} 个子切片当前同处于「${dominantHumanLabel}」状态${ratioNote}`, 'st-wb-slice-agg-text'),
      renderSliceGlyphLegend(mk),
    );
    const targetCandidate = firstSyncOrActionCell || fallbackFirstCell;
    if (targetCandidate && (typeof onOpenExecutionDrawer === 'function' || firstSyncOrActionCell)) {
      const syncBtn = mk('button', '一键同步检查', 'st-btn st-btn-xs st-btn-ghost');
      syncBtn.type = 'button';
      syncBtn.setAttribute('data-testid', 'slices-uniform-sync-check-btn');
      syncBtn.addEventListener('click', () => {
        const slCode = targetCandidate.slice.code || targetCandidate.slice.sliceId || '';
        const cellKey = `${slCode}:${targetCandidate.col.id}`;
        state._wbSliceHintDismissed = true;
        state.wbSelectedSliceCell = {
          slice: { ...targetCandidate.slice, displayTitle: targetCandidate.humanTitle },
          col: targetCandidate.col,
          cell: targetCandidate.cell,
        };
        state.execReturnCellKey = cellKey;
        if (typeof onOpenExecutionDrawer === 'function') {
          const actionId = targetCandidate.meta.bucketKey === 'needs_sync'
            ? 'semantic_triage'
            : (SLICE_COL_ACTION_MAP[targetCandidate.col.id] || 'artifact_validate');
          onOpenExecutionDrawer({ actionId, sliceCode: slCode, colId: targetCandidate.col.id });
        }
        onStateChange();
      });
      aggBanner.append(syncBtn);
    }
    tableCard.append(aggBanner);
  }

  const scroll = mk('div', null, 'st-table-wrap');
  const tbl = mk('table', null, 'st-table st-wb-slice-table');
  tbl.dataset.role = 'slices-board-table';
  tbl.setAttribute('data-role', 'slices-board-table');
  tbl.setAttribute('role', 'grid');
  const thead = mk('thead');
  const htr = mk('tr');
  htr.setAttribute('role', 'row');
  htr.append(mk('th', '功能与需求切片'));
  for (const col of cols) {
    htr.append(mk('th', col.label || col.title || col.id));
  }
  thead.append(htr);

  const tbody = mk('tbody');
  const cellBtnMatrix = [];

  if (slices.length === 0) {
    const tr = mk('tr');
    const td = mk('td', '当前仓库尚未发现需求或特性切片。可通过「构想与对话」逆推草稿或选择项目画像生成。', 'st-muted-xs');
    td.colSpan = cols.length + 1;
    tr.append(td);
    tbody.append(tr);
  } else {
    slices.forEach((sl, slIdx) => {
      const dLbl = sliceDisambig[slIdx];
      const slCode = sl.code || sl.sliceId || `slice-${slIdx}`;
      const humanTitle = dLbl?.title || sl.displayTitle || sl.title || slCode;
      const fullSliceLabel = dLbl?.fullLabel || humanTitle;
      const tr = mk('tr');
      tr.setAttribute('role', 'row');
      tr.dataset.sliceCode = slCode;
      if (sl.uid) tr.dataset.uid = sl.uid;
      tr.title = formatEntityHoverTooltip({
        title: humanTitle,
        id: slCode || sl.uid || '',
        path: sl.path || '',
      });

      const tdName = mk('td');
      const titleClamp = mk('div', null, 'st-wb-slice-title-clamp');
      titleClamp.dataset.fullLabel = fullSliceLabel;
      titleClamp.setAttribute('data-full-label', fullSliceLabel);
      const titleStrong = mk('strong', humanTitle, 'st-primary-title');
      titleStrong.dataset.fullLabel = fullSliceLabel;
      titleStrong.setAttribute('data-full-label', fullSliceLabel);
      titleClamp.append(titleStrong);
      if (dLbl?.isColliding && dLbl.disambigSuffix) {
        const disSpan = mk('span', `（${dLbl.disambigSuffix}）`, 'st-disambig-hint');
        disSpan.dataset.disambig = '1';
        titleClamp.append(disSpan);
      }
      tdName.append(titleClamp);

      let rowAnomalyMeta = null;
      for (const col of cols) {
        const m = classifySliceCellMeta(sl.cells?.[col.id], board.states);
        if (m.isAnomaly) {
          rowAnomalyMeta = m;
          break;
        }
      }
      if (rowAnomalyMeta) {
        const nameTop = mk('div', null, 'st-graph-controls');
        nameTop.style.marginTop = '4px';
        nameTop.append(
          createStatusBadgeNode(doc, rowAnomalyMeta.shortLabel, rowAnomalyMeta.tone, { withDot: true }),
        );
        tdName.append(nameTop);
      }
      tr.append(tdName);

      const rowBtns = [];
      cols.forEach((col, colIdx) => {
        const cell = sl.cells?.[col.id];
        const colLabel = col.label || col.title || col.id || '';
        const cellMeta = classifySliceCellMeta(cell, board.states);
        const cellKey = `${slCode}:${col.id}`;

        const td = mk('td');
        td.setAttribute('role', 'gridcell');
        td.dataset.sliceCell = cellKey;
        td.setAttribute('data-slice-cell', cellKey);

        const btnCls = `st-wb-slice-cell is-${cellMeta.stateClass}${cellMeta.isAnomaly ? ' is-anomaly' : ''}${cellMeta.isDanger ? ' is-danger' : ''}`;
        const btn = mk('button', null, btnCls);
        btn.type = 'button';
        btn.dataset.sliceCell = cellKey;
        btn.setAttribute('data-slice-cell', cellKey);
        btn.setAttribute('data-preserve-focus', `slice-cell:${cellKey}`);

        const cellAriaText = `${humanTitle} | ${colLabel}：${cellMeta.humanLabel}（回车打开工序抽屉）`;
        btn.setAttribute('aria-label', cellAriaText);
        btn.dataset.overflowTooltip = cellAriaText;
        btn.setAttribute('data-overflow-tooltip', cellAriaText);

        const gSpan = mk('span', cellMeta.glyph, 'st-slice-glyph');
        gSpan.dataset.glyphTone = cellMeta.tone;
        gSpan.setAttribute('data-glyph-tone', cellMeta.tone);
        gSpan.setAttribute('aria-hidden', 'true');
        btn.append(gSpan);

        if (cellMeta.isAnomaly && cellMeta.shortLabel) {
          btn.append(mk('span', cellMeta.shortLabel, 'st-slice-anomaly-label'));
        }

        const hoverCta = mk('span', '执行 ›', 'st-slice-hover-cta');
        hoverCta.setAttribute('aria-hidden', 'true');
        btn.append(hoverCta);

        const selectSliceCell = () => {
          state._wbSliceHintDismissed = true;
          state.wbSelectedSliceCell = { slice: { ...sl, code: slCode, displayTitle: humanTitle }, col, cell };
          state.execReturnCellKey = cellKey;
          onStateChange();
        };

        td.addEventListener('click', selectSliceCell);
        btn.addEventListener('click', ev => {
          ev?.stopPropagation?.();
          selectSliceCell();
        });
        btn.addEventListener('keydown', ev => {
          const k = ev?.key;
          if (!k) return;
          if (k === 'ArrowRight') {
            const nextBtn = cellBtnMatrix[slIdx]?.[colIdx + 1];
            if (nextBtn) { ev.preventDefault?.(); nextBtn.focus?.(); }
          } else if (k === 'ArrowLeft') {
            const prevBtn = cellBtnMatrix[slIdx]?.[colIdx - 1];
            if (prevBtn) { ev.preventDefault?.(); prevBtn.focus?.(); }
          } else if (k === 'ArrowDown') {
            const downBtn = cellBtnMatrix[slIdx + 1]?.[colIdx];
            if (downBtn) { ev.preventDefault?.(); downBtn.focus?.(); }
          } else if (k === 'ArrowUp') {
            const upBtn = cellBtnMatrix[slIdx - 1]?.[colIdx];
            if (upBtn) { ev.preventDefault?.(); upBtn.focus?.(); }
          } else if (k === 'Home') {
            const firstBtn = cellBtnMatrix[slIdx]?.[0];
            if (firstBtn) { ev.preventDefault?.(); firstBtn.focus?.(); }
          } else if (k === 'End') {
            const lastBtn = cellBtnMatrix[slIdx]?.[cols.length - 1];
            if (lastBtn) { ev.preventDefault?.(); lastBtn.focus?.(); }
          } else if (k === 'Enter' || k === ' ') {
            ev.preventDefault?.();
            selectSliceCell();
          }
        });

        rowBtns.push(btn);
        td.append(btn);
        tr.append(td);
      });
      cellBtnMatrix.push(rowBtns);
      tbody.append(tr);
    });
  }
  tbl.append(thead, tbody);
  scroll.append(tbl);
  tableCard.append(scroll);

  if (state.wbSelectedSliceCell) {
    const { slice, col, cell } = state.wbSelectedSliceCell;
    const slCode = slice.code || slice.sliceId || '';
    const colLabel = col.label || col.title || col.id || '';
    const cellMeta = classifySliceCellMeta(cell, board.states);
    const sliceHumanTitle = slice.displayTitle || humanizeDocumentBaseTitle(slice.path || '', slice.title || '') || slice.title || slCode;
    const det = mk('div', null, 'st-wb-subcard');
    det.dataset.sliceCode = slCode;
    det.title = formatEntityHoverTooltip({
      title: sliceHumanTitle,
      id: slCode || slice.uid || '',
      path: slice.path || '',
    });
    const detHead = mk('div', null, 'st-graph-controls');
    const closeDetBtn = mk('button', '收起明细', 'st-btn st-btn-xs st-btn-ghost');
    closeDetBtn.type = 'button';
    closeDetBtn.setAttribute('data-testid', 'slice-cell-close-detail-btn');
    closeDetBtn.addEventListener('click', () => {
      const returnKey = `${slCode}:${col.id}`;
      state.wbSelectedSliceCell = null;
      onStateChange();
      const triggerEl = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`)
        || tbl.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
      triggerEl?.focus?.({ preventScroll: true });
    });
    detHead.append(
      mk('strong', `切片明细：「${sliceHumanTitle}」— ${colLabel}`),
      createStatusBadgeNode(doc, cellMeta.humanLabel, cell?.tone || cellMeta.tone || 'zinc', { withDot: true }),
      closeDetBtn,
    );
    det.append(
      detHead,
      mk('p', cell?.detail || '', 'st-muted-xs'),
    );
    const cellItems = Array.isArray(cell?.items) && cell.items.length > 0
      ? cell.items
      : (cell?.paths || []).map(p => ({
        uid: '',
        code: '',
        path: p,
        title: humanizeDocumentBaseTitle(p, ''),
        typeLabel: '关联文件',
        statusLabel: '',
      }));
    if (cellItems.length > 0) {
      const itemStack = mk('div', null, 'st-wb-triage-list');
      for (const it of cellItems) {
        const iRow = mk('div', null, 'st-graph-controls');
        if (it.uid) iRow.dataset.uid = it.uid;
        if (it.code) iRow.dataset.entityCode = it.code;
        if (it.path) iRow.dataset.filePath = it.path;
        iRow.title = formatEntityHoverTooltip({
          title: it.title,
          id: it.code || it.uid || '',
          path: it.path || '',
        });
        const itSpan = mk('span', `${it.typeLabel || '受管制品'}：${it.title}`, 'st-primary-title');
        itSpan.dataset.fullLabel = `${it.typeLabel || '受管制品'}：${it.title}`;
        itSpan.setAttribute('data-full-label', `${it.typeLabel || '受管制品'}：${it.title}`);
        iRow.append(itSpan);
        if (it.statusLabel) iRow.append(badge(it.statusLabel, 'zinc'));
        itemStack.append(iRow);
      }
      det.append(itemStack);
    }
    if ((cell?.paths || []).length > 0) {
      const pathFold = mk('details', null, 'st-inline-files-fold');
      pathFold.append(mk('summary', `查看涉及的 ${cell.paths.length} 个文件路径`));
      const pRow = mk('div', null, 'st-wb-chip-row');
      for (const p of cell.paths) pRow.append(mk('code', p, 'st-inline-code'));
      pathFold.append(pRow);
      det.append(pathFold);
    }
    if (typeof opts.onOpenExecutionDrawer === 'function') {
      const actionId = SLICE_COL_ACTION_MAP[col.id] || 'artifact_validate';
      const runBtn = mk('button', '在执行抽屉运行该工序', 'st-btn st-btn-xs');
      runBtn.type = 'button';
      runBtn.setAttribute('data-testid', 'slice-cell-open-exec-drawer-btn');
      runBtn.addEventListener('click', () => {
        state.execReturnCellKey = `${slCode}:${col.id}`;
        opts.onOpenExecutionDrawer({ actionId, sliceCode: slCode, colId: col.id });
      });
      const actRow = mk('div', null, 'st-graph-controls');
      actRow.style.marginTop = '8px';
      actRow.append(runBtn);
      det.append(actRow);
    }
    tableCard.append(det);
  }
  wrap.append(tableCard);

  const triageFold = mk('details', null, 'st-card st-page-diagnostics-fold');
  triageFold.open = false;
  triageFold.setAttribute('data-testid', 'slices-triage-diagnostics-fold');
  triageFold.setAttribute('data-preserve-key', 'slices-triage-diagnostics-fold');
  triageFold.append(
    mk('summary', `底层文件变更分流明细与复核 (${totalChanged} 项变更)`),
    triageCard,
  );
  wrap.append(triageFold);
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
  preserveScrollAndFocus(host, () => {
    host.replaceChildren();

    if (!state.wbEntry) state.wbEntry = 'sop-reverse';

    const shell = mk('div', null, 'st-wb-shell');

    // Hero Header
    const hero = mk('div', null, 'st-card st-wb-hero');
    const hLeft = mk('div');
    const hTitleRow = mk('div', null, 'st-graph-controls');
    hTitleRow.append(
      badge('单窗闭环向导', 'indigo'),
      mk('h2', '零经验引导向导（单窗闭环）', 'st-wb-hero-title'),
    );
    hLeft.append(
      hTitleRow,
      mk('p', '无需记忆文件路径或命令参数：从对话/SOP 草稿逆推、初始化项目追溯配置或存量体检队列任选入口，在同窗口完成执行与双检。', 'st-muted-xs'),
    );
    const hRight = mk('div', null, 'st-graph-controls');
    if (typeof onRefreshWorkbench === 'function') {
      const refBtn = mk('button', '刷新向导数据', 'st-btn');
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => onRefreshWorkbench());
      hRight.append(refBtn);
    }
    if (typeof onOpenExecutionDrawer === 'function') {
      const drwBtn = mk('button', '打开工序执行抽屉', 'st-btn st-btn-primary');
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
  }, { doc });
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
    onClose = null,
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
    mk('h2', '工序执行与首轮双检抽屉', 'st-wb-h3'),
    createStatusBadgeNode(
      doc,
      state.execStatus === 'running' ? '执行中' : (state.execStatus === 'succeeded' ? '已通过' : (state.execStatus === 'failed' ? '未通过' : '待确认')),
      state.execStatus === 'running' ? 'indigo' : (state.execStatus === 'succeeded' ? 'emerald' : (state.execStatus === 'failed' ? 'rose' : 'zinc')),
      { withDot: true },
    ),
  );
  const closeBtn = mk('button', '收起', 'st-btn st-btn-xs');
  closeBtn.type = 'button';
  closeBtn.id = 'st-exec-drawer-close';
  closeBtn.setAttribute('data-testid', 'exec-drawer-close');
  closeBtn.addEventListener('click', () => {
    const returnKey = state.execReturnCellKey
      || (state.execSliceCode && state.execColId ? `${state.execSliceCode}:${state.execColId}` : '');
    state.execDrawerOpen = false;
    onStateChange();
    const restoreTriggerFocus = () => {
      if (!returnKey) return;
      const targetBtn = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
      targetBtn?.focus?.({ preventScroll: true });
    };
    restoreTriggerFocus();
    if (typeof onClose === 'function') {
      Promise.resolve(onClose()).finally(restoreTriggerFocus);
    }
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

  const runBtn = mk('button', state.execStatus === 'running' ? '流式执行中…' : '确认并执行', 'st-btn st-btn-primary');
  runBtn.type = 'button';
  runBtn.id = 'st-exec-run-btn';
  runBtn.disabled = !writable || !state.execHitl || state.execStatus === 'running';
  runBtn.addEventListener('click', async () => {
    state.execStatus = 'running';
    state.execLogs = ['正在申请一次性确认令牌并启动受控工序…\n'];
    state.execDeterministic = { status: 'running', label: '确定性校验器运行中…', detail: '' };
    state.execIndependentReview = { status: 'checking', label: '待核对独立审阅收据…', detail: '' };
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
  const d1 = state.execDeterministic || { status: 'pending', label: '待运行', detail: '将运行确定性脚本或图谱校验器' };
  dc1.append(
    mk('div', '① 确定性校验器', 'st-muted-xs'),
    createStatusBadgeNode(doc, d1.label, d1.status === 'passed' ? 'emerald' : (d1.status === 'failed' ? 'rose' : (d1.status === 'running' ? 'indigo' : 'zinc')), { withDot: true }),
    mk('div', d1.detail || '', 'st-muted-xs'),
  );
  const dc2 = mk('div', null, 'st-wb-subcard');
  const d2 = state.execIndependentReview || { status: 'pending', label: '待核对', detail: '独立只读审阅收据不得由执行者自签' };
  dc2.append(
    mk('div', '② 独立只读审阅收据状态', 'st-muted-xs'),
    createStatusBadgeNode(doc, d2.label, d2.status === 'aligned' ? 'emerald' : (d2.status === 'needs_review' ? 'amber' : 'indigo'), { withDot: true }),
    mk('div', d2.detail || '', 'st-muted-xs'),
  );
  dualStrip.append(dc1, dc2);
  aside.append(dualStrip);

  // 实时日志终端
  const logCard = mk('div', null, 'st-wb-log-wrap');
  logCard.append(mk('div', '实时流式执行日志', 'st-muted-xs'));
  const pre = mk('pre', state.execLogs.length > 0 ? state.execLogs.join('') : '等待确认后启动流式输出…', 'st-exec-log');
  logCard.append(pre);
  aside.append(logCard);

  // 底部协作续接入口（移除旧复制提示词断头路；只读模式给出清晰降级说明）
  const footer = mk('div', null, 'st-wb-action-bar');
  const fallbackPrompt = findDrawerIdePrompt(state.execActionId)
    || '请在当前仓库对选中问题执行受管校验与修订。';
  if (writable) {
    const sendSessionBtn = mk('button', '转入实时协作会话继续处理', 'st-btn');
    sendSessionBtn.type = 'button';
    sendSessionBtn.id = 'st-exec-open-session-btn';
    sendSessionBtn.setAttribute('data-dispatch', 'exec');
    sendSessionBtn.addEventListener('click', () => {
      const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
      if (typeof targetWin?.dispatchEvent === 'function') {
        const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
        if (typeof EvCtor === 'function') {
          targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
            detail: {
              dispatchTier: 'exec',
              prompt: state.execIdePrompt || fallbackPrompt,
              title: '执行抽屉协作修订',
            },
          }));
        }
      }
      onClose?.();
    });
    footer.append(sendSessionBtn);
  } else {
    footer.append(mk('span', '当前处于只读模式（--readonly），仅支持浏览日志；移除只读参数后可由智能体直接执行修订。', 'st-muted-xs'));
  }
  aside.append(footer);

  drawerHost.append(aside);
}
