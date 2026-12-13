// @requirement REQ-STUDIO-027
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture
// 存量代码反推补全制品（legacy-backfill）只读盘点与强制只读派发视图（零服务端导入，严禁使用 U+00B7）

import { createDomHelpers } from './shared.mjs';

function buildReadonlyBackfillPrompt({ modules, targetTypes, focusNote, allowedEdgesSummary }) {
  const modLines = modules.map(m => {
    const files = (m.sampleFiles || []).slice(0, 6).join(', ');
    return `- 模块 \`${m.moduleId}\`（源码 ${m.sourceCount} / 测试 ${m.testCount}）：${files || '按目录只读盘点'}`;
  });
  const typeNames = targetTypes.map(t => `${t.displayName} (${t.type})`).join('、');
  const lines = [
    '请以【严格只读调研模式】分析以下存量代码模块与测试文件，为当前仓库反推补齐制品链基线草案：',
    '',
    '### 一、本批只读盘点范围（严禁读取 .env / 密钥 / 凭据类文件）',
    ...modLines,
    '',
    `### 二、目标制品类型（落盘目录均在 artifacts/ 下）：${typeNames || 'requirement、decision、spec、scenario'}`,
    ...(allowedEdgesSummary?.length > 0 ? [`- 允许的制品关联边：${allowedEdgesSummary.slice(0, 12).join(' | ')}`] : []),
    ...(focusNote ? [`- 补充关注重点：${focusNote}`] : []),
    '',
    '### 三、硬性约束（禁止越界）',
    '1. 仅允许只读阅读所选模块源码与测试，**严禁修改任何源码文件，严禁在源码中插入注解**。',
    '2. 请基于真实代码实现与测试断言归纳业务需求、架构决策、增量规格与验收场景，严禁杜撰不存在的能力。',
    '3. 回复末尾必须输出一个合法的 ```studio-artifact-draft JSON 代码块（包含 summary 与 artifacts 数组，每项含 alias、type、title、status、summary、content、acceptanceCriteria 与 links），供用户在界面审核后确认落盘到 artifacts/。',
  ];
  return lines.join('\n');
}

export function renderCodeBackfillView(doc, state, opts) {
  const { mk, badge } = createDomHelpers(doc);
  const {
    snap,
    writable = true,
    onStateChange,
    onReloadCodeBackfill,
    onSwitchToProfiles,
    onDispatchCodeBackfill,
    onCopyText,
    onToast,
  } = opts;

  const wrap = mk('div', null, 'st-wb-section-stack');
  wrap.setAttribute('data-testid', 'dialogue-code-backfill-card');

  if (state._codeBackfillLoadError && !state.wbCodeBackfill) {
    const errCard = mk('div', null, 'st-card st-wb-panel-card');
    const errEl = mk('div', state._codeBackfillLoadError, 'st-wb-inline-error');
    errEl.setAttribute('role', 'alert');
    const retryBtn = mk('button', '重新扫描代码模块', 'st-btn st-btn-xs');
    retryBtn.type = 'button';
    retryBtn.setAttribute('data-testid', 'code-backfill-reload-btn');
    retryBtn.addEventListener('click', () => onReloadCodeBackfill?.());
    errCard.append(errEl, retryBtn);
    wrap.append(errCard);
    return wrap;
  }

  const data = state.wbCodeBackfill;
  if (!data) {
    const loading = mk('div', null, 'st-card st-wb-panel-card');
    loading.append(mk('p', '正在以只读方式扫描仓库代码模块、测试文件与制品覆盖情况…', 'st-muted-xs'));
    wrap.append(loading);
    return wrap;
  }

  const sum = data.summary || {};
  const modules = Array.isArray(data.modules) ? data.modules : [];
  const creatableTypes = Array.isArray(data.creatableTypes) ? data.creatableTypes : [];

  const isUnconfigured = snap?.configStatus === 'unconfigured' || !data.configured;
  const isProfileInvalid = snap?.profileContext?.exitGatePolicy === 'profile-config-invalid';
  const securityTier = state.env?.securityTier || state.securityTier || 'public';

  const kpiStrip = mk('div', null, 'st-lc-kpi-strip');
  const addKpi = (lbl, val, sub, tone) => {
    const c = mk('div', null, 'st-card st-lc-kpi-card');
    c.append(mk('div', lbl, 'st-muted-xs'), mk('div', val, 'st-lc-kpi-val st-tabular'), badge(sub, tone));
    kpiStrip.append(c);
  };
  addKpi('源码业务模块', `${sum.totalModules ?? 0} 个`, `源码 ${sum.totalSourceFiles ?? 0} | 测试 ${sum.totalTestFiles ?? 0}`, 'indigo');
  addKpi('待补基线模块', `${sum.uncoveredModules ?? 0} 个`, '建议每批勾选 1 至 5 个模块', (sum.uncoveredModules ?? 0) > 0 ? 'amber' : 'emerald');
  addKpi('已覆盖模块', `${sum.coveredModules ?? 0} 个`, '按图谱与本地反推台账统计', (sum.coveredModules ?? 0) > 0 ? 'emerald' : 'zinc');
  addKpi('已有文档制品', `${sum.existingArtifactCount ?? 0} 篇`, '落盘仅写 artifacts/ 不改源码', 'zinc');
  wrap.append(kpiStrip);

  if (isUnconfigured) {
    const gateBanner = mk('div', null, 'st-notice-banner is-warn st-focus-card-head');
    gateBanner.setAttribute('data-testid', 'code-backfill-unconfigured-gate');
    gateBanner.append(
      mk('span', '已只读盘点到上方代码模块！在派发智能体生成制品草案并落盘前，请先完成 1 步项目画像初始化（建立 artifact-graph.config.yaml）。'),
      (() => {
        const goBtn = mk('button', '先完成项目画像初始化 →', 'st-btn st-btn-emerald st-btn-xs');
        goBtn.type = 'button';
        goBtn.setAttribute('data-testid', 'code-backfill-goto-profiles-btn');
        goBtn.addEventListener('click', () => onSwitchToProfiles?.());
        return goBtn;
      })(),
    );
    wrap.append(gateBanner);
  } else if (isProfileInvalid) {
    const invBanner = mk('div', '当前仓库 profilePacks 配置存在校验错误，请先在「调整项目画像」修复后再发起反推落盘。', 'st-notice-banner is-warn');
    invBanner.setAttribute('data-testid', 'code-backfill-invalid-profile-gate');
    wrap.append(invBanner);
  } else if (!writable) {
    const roBanner = mk('div', '当前处于只读浏览模式，可查看模块覆盖清单并复制只读盘点指令，无法直接派发落盘。', 'st-notice-banner is-info');
    wrap.append(roBanner);
  }

  // 初始化选中状态（未建链态不预勾复选框，避免与前置初始化提示冲突）
  if (!Array.isArray(state.wbBackfillSelectedModules)) {
    state.wbBackfillSelectedModules = isUnconfigured
      ? []
      : modules
          .filter(m => m.coverageStatus === 'uncovered')
          .slice(0, 3)
          .map(m => m.moduleId);
  }
  const validModIds = new Set(modules.map(m => m.moduleId));
  state.wbBackfillSelectedModules = state.wbBackfillSelectedModules.filter(id => validModIds.has(id));

  if (!Array.isArray(state.wbBackfillSelectedTypes) || state.wbBackfillSelectedTypes.length === 0) {
    const defaults = creatableTypes.filter(t => t.defaultSelected).map(t => t.type);
    state.wbBackfillSelectedTypes = defaults.length > 0 ? defaults : creatableTypes.slice(0, 4).map(t => t.type);
  }

  const modCard = mk('div', null, 'st-card st-wb-panel-card');
  const modHead = mk('div', null, 'st-wb-card-head');
  modHead.append(
    mk(
      'h3',
      isUnconfigured
        ? '已盘点代码模块预览（完成上方 1 步初始化后即可勾选派发）'
        : '第一步：勾选本批要反推补全的代码模块（每次建议 1 至 5 个）',
      'st-wb-h3',
    ),
    (() => {
      const refBtn = mk('button', '重新扫描覆盖率', 'st-btn st-btn-xs');
      refBtn.type = 'button';
      refBtn.setAttribute('data-testid', 'code-backfill-refresh-btn');
      refBtn.addEventListener('click', () => onReloadCodeBackfill?.());
      return refBtn;
    })(),
  );
  modCard.append(modHead);

  if (modules.length === 0) {
    modCard.append(mk('p', '未扫描到业务源码或测试文件（已自动跳过 .env、密钥文件与构建缓存目录）。', 'st-muted-xs'));
  } else {
    const list = mk('div', null, 'real-repo-case-list');
    for (const mod of modules.slice(0, 40)) {
      const checked = state.wbBackfillSelectedModules.includes(mod.moduleId);
      const row = mk('div', null, 'list-row');
      row.setAttribute('data-testid', `code-backfill-module-${mod.moduleId}`);
      const left = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.disabled = !checked && state.wbBackfillSelectedModules.length >= 5;
      cb.addEventListener('change', () => {
        const next = new Set(state.wbBackfillSelectedModules);
        if (cb.checked && next.size < 5) next.add(mod.moduleId);
        else next.delete(mod.moduleId);
        state.wbBackfillSelectedModules = [...next];
        onStateChange?.();
      });
      const sampleTxt = (mod.sampleFiles || []).slice(0, 3).join(' | ');
      left.append(
        cb,
        mk('strong', mod.moduleId, 'st-primary-title'),
        mk('span', `源码 ${mod.sourceCount} / 测试 ${mod.testCount}${sampleTxt ? ` | ${sampleTxt}` : ''}`, 'st-muted-xs'),
      );
      const right = mk('div', null, 'st-focus-title-row st-case-row-right');
      right.append(
        mod.coverageStatus === 'covered'
          ? badge(`已覆盖 (${mod.coveredArtifactIds.slice(0, 2).join(', ')})`, 'emerald')
          : badge('待补基线', 'amber'),
      );
      row.append(left, right);
      list.append(row);
    }
    modCard.append(list);
  }
  wrap.append(modCard);

  const cfgCard = mk('div', null, 'st-card st-wb-panel-card');
  cfgCard.append(mk('h3', '第二步：确认期望生成的制品类型与只读安全边界', 'st-wb-h3'));
  if (creatableTypes.length > 0) {
    const typeRow = mk('div', null, 'st-wb-chip-row');
    for (const ct of creatableTypes) {
      const isOn = state.wbBackfillSelectedTypes.includes(ct.type);
      const lbl = mk('label', null, 'st-wb-check-label');
      const cb = mk('input');
      cb.type = 'checkbox';
      cb.checked = isOn;
      cb.setAttribute('data-testid', `code-backfill-type-${ct.type}`);
      cb.addEventListener('change', () => {
        const next = new Set(state.wbBackfillSelectedTypes);
        if (cb.checked) next.add(ct.type);
        else next.delete(ct.type);
        state.wbBackfillSelectedTypes = [...next];
        onStateChange?.();
      });
      lbl.append(cb, mk('span', `${ct.displayName} (${ct.type})`));
      typeRow.append(lbl);
    }
    cfgCard.append(typeRow);
  } else {
    cfgCard.append(mk('div', '初始化项目画像后将按当前画像自动列出 artifacts/ 下的可用制品类型。', 'st-muted-xs'));
  }

  const noteInp = mk('input', null, 'st-input');
  noteInp.placeholder = '可选：补充本批重点关注范围（例如核心状态机、异常处理或外部接口边界）';
  noteInp.value = state.wbBackfillFocusNote || '';
  noteInp.setAttribute('data-testid', 'code-backfill-note-input');
  noteInp.addEventListener('input', () => { state.wbBackfillFocusNote = noteInp.value; });
  cfgCard.append(noteInp);

  const needPublicAck = securityTier === 'public';
  if (needPublicAck) {
    const ackLbl = mk('label', null, 'st-wb-check-label');
    const ackCb = mk('input');
    ackCb.type = 'checkbox';
    ackCb.checked = Boolean(state.wbBackfillPublicEgressAck);
    ackCb.setAttribute('data-testid', 'code-backfill-egress-ack');
    ackCb.addEventListener('change', () => {
      state.wbBackfillPublicEgressAck = ackCb.checked;
      onStateChange?.();
    });
    ackLbl.append(ackCb, mk('span', '我已确认仅向本机智能体发送所选业务模块相对路径（已自动排除 .env 与密钥文件），且严格限定为只读调研不改源码'));
    cfgCard.append(ackLbl);
  }

  const chosenMods = modules.filter(m => state.wbBackfillSelectedModules.includes(m.moduleId));
  const chosenTypes = creatableTypes.filter(t => state.wbBackfillSelectedTypes.includes(t.type));
  const promptText = buildReadonlyBackfillPrompt({
    modules: chosenMods,
    targetTypes: chosenTypes,
    focusNote: String(state.wbBackfillFocusNote || '').trim(),
    allowedEdgesSummary: data.allowedEdgesSummary,
  });

  const canDispatch = Boolean(
    writable
    && !isUnconfigured
    && !isProfileInvalid
    && chosenMods.length > 0
    && (!needPublicAck || state.wbBackfillPublicEgressAck),
  );

  const actBar = mk('div', null, 'st-wb-hitl-bar');
  const copyBtn = mk('button', '复制只读盘点指令', 'st-btn st-btn-xs');
  copyBtn.type = 'button';
  copyBtn.disabled = chosenMods.length === 0;
  copyBtn.setAttribute('data-testid', 'code-backfill-copy-btn');
  copyBtn.addEventListener('click', () => {
    if (typeof onCopyText === 'function') onCopyText(promptText);
    onToast?.('已复制只读盘点指令', { tone: 'emerald' });
  });

  const dispatchBtn = mk('button', '由智能体只读盘点并生成草案', 'st-btn st-btn-emerald');
  dispatchBtn.type = 'button';
  dispatchBtn.disabled = !canDispatch;
  dispatchBtn.setAttribute('data-testid', 'code-backfill-dispatch-btn');
  dispatchBtn.title = canDispatch
    ? '以强制只读模式（think + readonly）派发本机智能体阅读所选模块并输出草案预览卡'
    : '请先完成画像初始化、勾选模块并确认只读外发边界';
  dispatchBtn.addEventListener('click', () => {
    if (!canDispatch) return;
    onDispatchCodeBackfill?.({
      moduleIds: chosenMods.map(m => m.moduleId),
      prompt: promptText,
      title: `存量反推：${chosenMods.map(m => m.moduleId).slice(0, 2).join(' / ')}`,
    });
  });

  actBar.append(
    mk('span', '安全保证：服务端强制只读工具档（readonly），落盘仅写 artifacts/ 经人工审核后生效。', 'st-muted-xs'),
    (() => {
      const grp = mk('div', null, 'st-graph-controls');
      grp.append(copyBtn, dispatchBtn);
      return grp;
    })(),
  );
  cfgCard.append(actBar);
  wrap.append(cfgCard);
  return wrap;
}
