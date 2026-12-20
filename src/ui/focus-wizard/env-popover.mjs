// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 顶栏环境胶囊格式化与本机智能体引擎/隐私保护/托管项目设置弹窗（mountEnvironmentPopover）。

import { createStatusBadgeNode } from '../tri-shell-state.mjs';
import { createDom } from './shared.mjs';

export function formatHostShortName(hostId) {
  const clean = String(hostId || '').trim().toLowerCase();
  if (!clean || clean === 'auto') return '自动引擎';
  if (clean.includes('claude')) return 'Claude';
  if (clean.includes('codex')) return 'Codex';
  if (clean.includes('deepseek') || clean === 'dsh') return 'DeepSeek 助手';
  if (clean.includes('kimi')) return 'Kimi';
  if (clean.includes('antigravity') || clean === 'agy') return 'AGY';
  return hostId;
}

export function formatEnvPillLabel(envState, fallbackRepoName = '未选项目', writable = true) {
  const proj = envState?.activeProjectName || fallbackRepoName || '未选项目';
  const hosts = Array.isArray(envState?.availableHosts) ? envState.availableHosts : [];
  const firstReady = hosts.find(h => h && (h.available || h.ready));
  const effectiveId = envState?.effectiveHostId
    || (envState?.preferredHostId && envState.preferredHostId !== 'auto' ? envState.preferredHostId : null)
    || firstReady?.hostId
    || firstReady?.id
    || 'auto';
  const hostName = formatHostShortName(effectiveId);
  const rwLabel = (envState?.writable ?? writable) !== false ? '可写' : '只读';
  return `${proj} | ${hostName} | ${rwLabel}`;
}

const KNOWN_HOST_CATALOG = Object.freeze([
  { id: 'antigravity', label: 'Antigravity CLI (agy)', installHint: '安装 Antigravity CLI (agy) 并完成登录；如在企业内网请在下方配置前置环境脚本' },
  { id: 'claude-code', label: 'Claude Code CLI', installHint: '安装 Claude Code CLI 并执行 claude login 完成登录' },
  { id: 'codex', label: 'Codex CLI', installHint: '安装 Codex CLI 并执行 codex login 完成登录' },
  { id: 'kimi-code', label: 'Kimi Code CLI', installHint: '安装 Kimi Code CLI 并完成终端授权登录' },
  { id: 'deepseek-harness', label: 'DeepSeek 助手（DeepSeek Harness）', installHint: '安装 DeepSeek Harness 并配置本地运行凭据' },
]);

function readPreferredReviewerHostId(envState) {
  if (envState?.preferredReviewerHostId) return String(envState.preferredReviewerHostId);
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('studio.preferredReviewerHostId') || 'auto';
    }
  } catch {}
  return 'auto';
}

function writePreferredReviewerHostId(val) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('studio.preferredReviewerHostId', String(val || 'auto'));
    }
  } catch {}
}

export function mountEnvironmentPopover(host, opts = {}) {
  if (!host) return;
  const {
    doc = document,
    envState = null,
    appStatus = null,
    writable = true,
    securityTier = 'public',
    modelBindings = {},
    onLoadHostModels = null,
    onSaveModelBindings = null,
    onClose = null,
    onSwitchEnv = null,
    onPatchEnv = null,
    onSwitchSecurityTier = null,
    onCreateBlankSkill = null,
    isReadOnlyConsumer = false,
    onReplayOnboarding = null,
    onOpenSetupInstaller = null,
  } = opts;
  const applyEnvPatch = patch => (onPatchEnv || onSwitchEnv)?.(patch);
  const { mk, badge } = createDom(doc);
  host.replaceChildren();

  const header = mk('div', null, 'st-env-pop-head');
  header.append(
    mk('strong', '本机智能体引擎与隐私保护设置', 'st-env-pop-title'),
    (() => {
      const closeBtn = mk('button', '✕', 'st-btn st-btn-xs st-env-pop-close-btn');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', '关闭引擎与环境配置弹窗');
      closeBtn.addEventListener('click', () => onClose?.());
      return closeBtn;
    })(),
  );
  host.append(header);
  const scrollHint = mk('div', '↓ 下滑查看全部设置；切换后立即生效，无需保存。', 'st-muted-xs');
  scrollHint.setAttribute('data-testid', 'env-popover-scroll-hint');
  host.append(scrollHint);

  const canMutateEnv = !isReadOnlyConsumer && (envState?.writable ?? writable) !== false && !Boolean(envState?.readonlyLocked);
  // 区块一：数据隐私保护档位
  const tierSec = mk('div', null, 'st-env-section st-env-tier-section');
  tierSec.append(mk('div', '数据隐私保护档位', 'st-env-sec-title'));
  const tierList = mk('div', null, 'st-env-tier-grid');
  tierList.setAttribute('role', 'radiogroup');
  tierList.setAttribute('aria-label', '数据隐私保护档位');
  const activeTier = securityTier === 'intranet' ? 'intranet' : 'public';
  for (const [tierKey, testId, tierLabel] of [
    ['intranet', 'env-popover-tier-intranet', '公司内网模型直连（数据不出内网）'],
    ['public', 'env-popover-tier-public', '外部公网模型自动脱敏（原件留本机；文档、表格、图谱与图片中的敏感内容按统一规则检查，无法确认安全的输入会阻止发送）'],
  ]) {
    const selected = activeTier === tierKey;
    const tBtn = mk('button', null, `st-env-tier-btn${selected ? ' is-selected' : ''}`);
    tBtn.type = 'button';
    tBtn.disabled = !canMutateEnv;
    tBtn.setAttribute('role', 'radio');
    tBtn.setAttribute('aria-checked', String(selected));
    tBtn.setAttribute('data-testid', testId);
    tBtn.append(
      mk('span', tierLabel),
      ...(selected ? [badge('当前使用 ✓', 'emerald')] : []),
    );
    tBtn.addEventListener('click', () => {
      if (!canMutateEnv) return;
      void onSwitchSecurityTier?.(tierKey);
    });
    tierList.append(tBtn);
  }
  tierSec.append(tierList);
  host.append(tierSec);

  // 区块二：受支持 CLI 多智能体池配置（默认主执行者 + 默认独立审阅者 + 启动前置环境脚本）
  const engineSec = mk('div', null, 'st-env-section st-env-engine-section');
  engineSec.setAttribute('data-testid', 'env-popover-cli-pool-section');
  engineSec.append(
    mk('div', '本机智能体引擎（选择策略与本次执行者）', 'st-env-sec-title'),
    mk('div', '工作台统一通过本机已登录的受支持智能体（Antigravity、Claude Code、Codex、Kimi Code、DeepSeek 助手）编排对话澄清、修订与独立复核。', 'st-muted-xs'),
  );

  const detected = Array.isArray(envState?.preEntryReadiness?.cliHosts) && envState.preEntryReadiness.cliHosts.length > 0
    ? envState.preEntryReadiness.cliHosts
    : (Array.isArray(envState?.availableHosts) ? envState.availableHosts : []);
  const preferred = envState?.preferredHostId || 'auto';
  const preferredReviewer = readPreferredReviewerHostId(envState);
  const hostGrid = mk('div', null, 'st-env-host-grid');

  const autoSelected = preferred === 'auto';
  const effectiveHostId = envState?.effectiveHostId && envState.effectiveHostId !== 'auto' ? envState.effectiveHostId : '';
  const effectiveShort = effectiveHostId ? formatHostShortName(effectiveHostId) : '';
  const autoBtn = mk('button', null, `st-env-host-btn${autoSelected ? ' is-selected' : ''}`);
  autoBtn.type = 'button';
  autoBtn.disabled = !canMutateEnv;
  autoBtn.dataset.hostOption = 'auto';
  autoBtn.append(
    mk('span', effectiveShort ? `自动优选可用 CLI（本次：${effectiveShort}）` : '自动优选可用 CLI'),
    autoSelected ? badge('当前策略 ✓', 'emerald') : badge('推荐', 'indigo'),
  );
  autoBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    applyEnvPatch({ preferredHostId: 'auto' });
  });
  hostGrid.append(autoBtn);

  const mergedHosts = [];
  const seen = new Set();
  for (const h of detected) {
    const rawId = h?.hostId || h?.id;
    if (!rawId) continue;
    const normId = rawId === 'claude'
      ? 'claude-code'
      : (rawId === 'dsh' ? 'deepseek-harness' : (rawId === 'agy' ? 'antigravity' : rawId));
    if (seen.has(normId)) continue;
    seen.add(normId);
    const known = KNOWN_HOST_CATALOG.find(k => k.id === normId);
    const label = known ? known.label : (h.label || h.name || formatHostShortName(normId));
    mergedHosts.push({ ...h, id: normId, rawId, label, installHint: known?.installHint || '' });
  }
  for (const k of KNOWN_HOST_CATALOG) {
    if (!seen.has(k.id)) mergedHosts.push({ id: k.id, rawId: k.id, label: k.label, installHint: k.installHint, ready: false, available: false, version: null });
  }

  const readyHosts = mergedHosts.filter(h => Boolean(h.available ?? h.ready));

  for (const h of mergedHosts) {
    const ready = Boolean(h.available ?? h.ready);
    const active = preferred === h.id || preferred === h.rawId;
    const hb = mk('button', null, `st-env-host-btn${active ? ' is-selected' : ''}`);
    hb.type = 'button';
    hb.dataset.hostOption = h.id;
    hb.disabled = !ready || !canMutateEnv;
    const ver = h.version ? ` v${String(h.version).replace(/^v/i, '')}` : '';
    const badgesWrap = mk('span', null, 'st-env-host-badges');
    badgesWrap.append(
      createStatusBadgeNode(doc, ready ? `本机已就绪${ver}` : '未安装', ready ? 'indigo' : 'zinc', { withDot: true }),
    );
    if (active) badgesWrap.append(badge('当前主执行 ✓', 'emerald'));
    if (autoSelected && (effectiveHostId === h.id || effectiveHostId === h.rawId)) badgesWrap.append(badge('本次将使用', 'emerald'));
    hb.append(
      mk('span', h.label || formatHostShortName(h.id)),
      badgesWrap,
    );
    hb.addEventListener('click', () => {
      if (!ready || !canMutateEnv) return;
      applyEnvPatch({ preferredHostId: h.id });
    });
    hostGrid.append(hb);
  }
  engineSec.append(hostGrid);
  if (autoSelected) engineSec.append(mk('div', '自动模式每次按可用性选择；上方按钮显示当前策略，页面顶部引擎胶囊与本次标签显示本次实际执行者。', 'st-muted-xs'));

  // 默认独立审阅者选择
  const reviewerWrap = mk('div', null, 'st-env-reviewer-row');
  reviewerWrap.setAttribute('data-testid', 'env-popover-reviewer-section');
  reviewerWrap.append(mk('div', '默认独立审阅者（异构复核优先）', 'st-env-sec-title'));
  const reviewerSel = mk('select', null, 'st-select');
  reviewerSel.setAttribute('data-testid', 'env-popover-reviewer-select');
  reviewerSel.setAttribute('aria-label', '选择默认独立审阅者 CLI');
  const revAutoOpt = mk('option', '自动挑选异构可用 CLI（推荐）');
  revAutoOpt.value = 'auto';
  if (preferredReviewer === 'auto') revAutoOpt.selected = true;
  reviewerSel.append(revAutoOpt);
  for (const h of readyHosts) {
    const opt = mk('option', `${h.label}（${formatHostShortName(h.id)}）`);
    opt.value = h.id;
    if (preferredReviewer === h.id) opt.selected = true;
    reviewerSel.append(opt);
  }
  reviewerSel.disabled = readyHosts.length === 0 || !canMutateEnv;
  reviewerSel.addEventListener('change', () => {
    if (!canMutateEnv) return;
    writePreferredReviewerHostId(reviewerSel.value);
    applyEnvPatch({ preferredReviewerHostId: reviewerSel.value });
  });
  reviewerWrap.append(reviewerSel);
  engineSec.append(reviewerWrap);

  // 分层模型路由配置（折叠展示以保持移动端弹窗紧凑：explore / exec / review）
  if (!isReadOnlyConsumer && typeof onSaveModelBindings === 'function') {
    const modelFold = mk('details', null, 'st-env-advanced-fold');
    modelFold.setAttribute('data-testid', 'env-popover-model-bindings-fold');
    modelFold.append(mk('summary', '分层模型路由（探索 / 日常执行 / 独立审阅）'));
    const mbBody = mk('div', null, 'st-env-section');
    const curBindings = modelBindings && typeof modelBindings === 'object' ? modelBindings : {};
    const draft = {
      explore: { hostId: curBindings.explore?.hostId || preferred || 'auto', modelId: curBindings.explore?.modelId || '' },
      exec: { hostId: curBindings.exec?.hostId || preferred || 'auto', modelId: curBindings.exec?.modelId || '' },
      review: { hostId: curBindings.review?.hostId || preferredReviewer || 'auto', modelId: curBindings.review?.modelId || '' },
    };
    const modelDatalistId = 'st-env-detected-models-list';
    const datalist = mk('datalist');
    datalist.id = modelDatalistId;
    mbBody.append(datalist);
    const loadModelsHint = mk('div', '展开后自动按需探测当前宿主可用模型，亦可手动填写精确模型标识。', 'st-muted-xs');
    const populateModels = async (targetHostId, forceRefresh = false) => {
      if (typeof onLoadHostModels !== 'function') return;
      loadModelsHint.textContent = '正在探测可用模型列表…';
      try {
        const res = await onLoadHostModels(targetHostId || 'antigravity', forceRefresh);
        const list = Array.isArray(res?.models) ? res.models : [];
        datalist.replaceChildren();
        for (const m of list) {
          const opt = mk('option');
          opt.value = m.id || '';
          opt.label = m.label || m.id || '';
          datalist.append(opt);
        }
        loadModelsHint.textContent = list.length > 0
          ? `已探测到 ${list.length} 个可用模型（已填入候选项）`
          : (res?.note || '当前宿主未返回模型清单，可留空使用默认或手动填写标识');
      } catch {
        loadModelsHint.textContent = '模型列表探测失败，已降级为手动填写模式';
      }
    };
    let modelsLoadedOnce = false;
    modelFold.addEventListener('toggle', () => {
      if (modelFold.open && !modelsLoadedOnce) {
        modelsLoadedOnce = true;
        void populateModels(preferred === 'auto' ? 'antigravity' : preferred, false);
      }
    });
    const quotaWarn = mk('div', '', 'st-muted-xs');
    const syncQuotaHint = () => {
      quotaWarn.textContent = /opus|xhigh|carbon-high/i.test(draft.exec.modelId || '')
        ? '提示：日常执行槽位选择了审阅级高阶模型，请注意额度和耗时消耗。'
        : '';
    };
    for (const [tierKey, tierLabel] of [
      ['explore', '只读探索 / 讨论'],
      ['exec', '日常文档与代码执行'],
      ['review', '独立冷读审阅（建议异构高阶模型）'],
    ]) {
      const row = mk('div', null, 'st-env-reviewer-row');
      row.append(mk('div', tierLabel, 'st-muted-xs'));
      const inputsRow = mk('div', null, 'st-env-input-row');
      const hSel = mk('select', null, 'st-select');
      hSel.setAttribute('data-testid', `env-model-host-${tierKey}`);
      const hAuto = mk('option', '自动');
      hAuto.value = 'auto';
      if (draft[tierKey].hostId === 'auto') hAuto.selected = true;
      hSel.append(hAuto);
      for (const h of readyHosts) {
        const o = mk('option', formatHostShortName(h.id));
        o.value = h.id;
        if (draft[tierKey].hostId === h.id) o.selected = true;
        hSel.append(o);
      }
      hSel.disabled = !canMutateEnv;
      hSel.addEventListener('change', () => {
        draft[tierKey].hostId = hSel.value;
      });
      const mInp = mk('input', null, 'st-input');
      mInp.type = 'text';
      mInp.setAttribute('list', modelDatalistId);
      mInp.setAttribute('data-testid', `env-model-id-${tierKey}`);
      mInp.placeholder = '默认（留空）或选择/输入模型标识';
      mInp.value = draft[tierKey].modelId;
      mInp.disabled = !canMutateEnv;
      mInp.addEventListener('input', () => {
        draft[tierKey].modelId = mInp.value.trim();
        syncQuotaHint();
      });
      inputsRow.append(hSel, mInp);
      row.append(inputsRow);
      mbBody.append(row);
    }
    syncQuotaHint();
    const actRow = mk('div', null, 'st-env-rw-row');
    const refreshModelsBtn = mk('button', '刷新模型列表', 'st-btn st-btn-xs');
    refreshModelsBtn.type = 'button';
    refreshModelsBtn.disabled = !canMutateEnv;
    refreshModelsBtn.addEventListener('click', () => {
      void populateModels(preferred === 'auto' ? 'antigravity' : preferred, true);
    });
    const saveMbBtn = mk('button', '保存分层路由', 'st-btn st-btn-xs');
    saveMbBtn.type = 'button';
    saveMbBtn.setAttribute('data-testid', 'env-model-bindings-save-btn');
    saveMbBtn.disabled = !canMutateEnv;
    saveMbBtn.addEventListener('click', () => {
      void onSaveModelBindings({
        explore: { hostId: draft.explore.hostId, modelId: draft.explore.modelId || null },
        exec: { hostId: draft.exec.hostId, modelId: draft.exec.modelId || null },
        review: { hostId: draft.review.hostId, modelId: draft.review.modelId || null },
      });
    });
    actRow.append(refreshModelsBtn, saveMbBtn);
    mbBody.append(loadModelsHint, quotaWarn, actRow);
    modelFold.append(mbBody);
    engineSec.append(modelFold);
  }

  // 可选：企业内网 / 代理启动前置环境脚本（仅保存路径，绝不展示脚本原文或凭据）
  const initSec = mk('div', null, 'st-env-reviewer-row');
  initSec.setAttribute('data-testid', 'env-popover-cli-init-script-section');
  initSec.append(
    mk('div', '启动前置环境脚本（可选，企业内网/代理）', 'st-env-sec-title'),
    mk('div', '纯静态读取 export KEY=VALUE 代理与证书字面量（不执行脚本，不支持变量展开与命令替换，不输出脚本正文）。', 'st-muted-xs'),
  );
  const initRow = mk('div', null, 'st-env-input-row');
  const initInp = mk('input', null, 'st-input');
  initInp.type = 'text';
  initInp.setAttribute('data-testid', 'env-popover-cli-init-script-input');
  initInp.setAttribute('aria-label', 'CLI 启动前置环境脚本路径');
  initInp.placeholder = '例如 /etc/profile.d/proxy.sh 或用户主目录脚本路径';
  initInp.value = String(envState?.cliEnvInitScript || '');
  const canEditInitScript = canMutateEnv;
  initInp.disabled = !canEditInitScript;
  const initSaveBtn = mk('button', '保存并检测', 'st-btn st-btn-primary st-btn-xs');
  initSaveBtn.type = 'button';
  initSaveBtn.setAttribute('data-testid', 'env-popover-cli-init-script-save');
  initSaveBtn.disabled = !canEditInitScript;
  const initClearBtn = mk('button', '清空', 'st-btn st-btn-xs');
  initClearBtn.type = 'button';
  initClearBtn.setAttribute('data-testid', 'env-popover-cli-init-script-clear');
  initClearBtn.disabled = !canEditInitScript || !String(envState?.cliEnvInitScript || '').trim();
  initSaveBtn.addEventListener('click', async () => {
    if (!canEditInitScript || initSaveBtn.disabled) return;
    initSaveBtn.disabled = true;
    initSaveBtn.classList.add('is-loading');
    initSaveBtn.textContent = '检测中…';
    initClearBtn.disabled = true;
    try {
      await applyEnvPatch({ cliEnvInitScript: String(initInp.value || '').trim() });
    } finally {
      if (initSaveBtn.isConnected) {
        initSaveBtn.classList.remove('is-loading');
        initSaveBtn.textContent = '保存并检测';
        initSaveBtn.disabled = !canEditInitScript;
      }
      if (initClearBtn.isConnected) {
        initClearBtn.disabled = !canEditInitScript || !String(envState?.cliEnvInitScript || '').trim();
      }
    }
  });
  initClearBtn.addEventListener('click', async () => {
    if (!canEditInitScript || initClearBtn.disabled) return;
    initInp.value = '';
    initClearBtn.disabled = true;
    initClearBtn.textContent = '清空中…';
    try {
      await applyEnvPatch({ cliEnvInitScript: '' });
    } finally {
      if (initClearBtn.isConnected) {
        initClearBtn.textContent = '清空';
      }
    }
  });
  initRow.append(initInp, initSaveBtn, initClearBtn);
  initSec.append(initRow);

  const initStatus = envState?.cliEnvInitStatus || null;
  const initStatusWrap = mk('div', null, 'st-env-rw-row');
  initStatusWrap.setAttribute('data-testid', 'env-popover-cli-init-script-status');
  if (initStatus?.configured) {
    if (initStatus.ok && initStatus.proxyDetected) {
      const proxyKeys = (initStatus.appliedKeys || []).filter(k => /proxy/i.test(k));
      initStatusWrap.append(createStatusBadgeNode(
        doc,
        `脚本已生效 | 检测到代理变量${proxyKeys.length ? ` (${proxyKeys.slice(0, 3).join(', ')})` : ''}`,
        'emerald',
        { withDot: true },
      ));
    } else if (initStatus.ok) {
      initStatusWrap.append(createStatusBadgeNode(doc, '已静态解析（未检测到代理环境变量）', 'indigo', { withDot: true }));
    } else {
      const INIT_SCRIPT_ERR_LABELS = {
        INIT_SCRIPT_NOT_FOUND: '脚本文件不存在',
        INIT_SCRIPT_TIMEOUT: '脚本读取超时',
        INIT_SCRIPT_UNSAFE_FILE: '拒绝符号链接或非常规文件',
        INIT_SCRIPT_OWNER_MISMATCH: '文件属主与当前用户不一致',
        INIT_SCRIPT_DYNAMIC_SYNTAX_REJECTED: '包含不支持的变量展开或命令替换语法',
        INIT_SCRIPT_TOO_LARGE: '文件体积超出安全上限（256 KB）',
        INVALID_INIT_SCRIPT_PATH: '路径格式不合法',
        INIT_SCRIPT_READ_FAILED: '无法读取脚本文件',
      };
      const errLabel = INIT_SCRIPT_ERR_LABELS[initStatus.error] || '静态解析失败';
      initStatusWrap.append(createStatusBadgeNode(doc, `前置脚本异常：${errLabel}`, 'rose', { withDot: true }));
    }
  } else {
    initStatusWrap.append(mk('span', '未配置前置脚本（使用当前终端环境直连）', 'st-muted-xs'));
  }
  initSec.append(initStatusWrap);
  engineSec.append(initSec);

  if (readyHosts.length === 0) {
    const zeroGuide = mk('div', null, 'st-notice-banner is-warn st-env-cli-guide');
    zeroGuide.setAttribute('data-testid', 'env-popover-zero-cli-guide');
    zeroGuide.append(
      mk('strong', '当前未检测到可用本机 CLI 智能体'),
      mk('div', '请先在本机安装并登录以下任意受支持 CLI，完成后刷新检测即可开始协作：', 'st-muted-xs'),
      ...KNOWN_HOST_CATALOG.map(k => mk('div', `${k.label}：${k.installHint}`, 'st-muted-xs')),
    );
    engineSec.append(zeroGuide);
  } else if (readyHosts.length === 1) {
    const singleWarn = mk(
      'div',
      `当前仅检测到 1 个可用 CLI（${readyHosts[0].label}）。单宿主同模型自审不计入独立审阅门禁，建议再安装并登录第二个受支持 CLI 以启用异构复核。`,
      'st-notice-banner is-warn',
    );
    singleWarn.setAttribute('data-testid', 'env-popover-single-cli-warn');
    engineSec.append(singleWarn);
  }

  host.append(engineSec);

  const advFold = mk('details', null, 'st-env-advanced-fold');
  advFold.append(mk('summary', '更多：工作目录切换与读写权限设置'));

  const projSec = mk('div', null, 'st-env-section');
  projSec.append(mk('div', '托管技能项目 (用户主目录 SkillStudio/Projects)', 'st-env-sec-title'));
  const managed = Array.isArray(envState?.managedProjects) ? envState.managedProjects : [];
  if (managed.length > 0) {
    const list = mk('div', null, 'st-env-proj-list');
    for (const mp of managed) {
      const mpPath = mp.path || mp.realPath || '';
      const isCur = mpPath && envState?.activeRoot && mpPath === envState.activeRoot;
      const btn = mk('button', null, `st-env-proj-item${isCur ? ' is-active' : ''}`);
      btn.type = 'button';
      btn.disabled = !canMutateEnv;
      btn.dataset.managedProject = mp.slug || mp.name || mpPath;
      btn.append(
        mk('span', mp.title || mp.name || mp.slug),
        badge(isCur ? '当前' : '切换', isCur ? 'emerald' : 'zinc'),
      );
      btn.addEventListener('click', () => {
        if (!canMutateEnv) return;
        applyEnvPatch({ lastWorkspaceRoot: mpPath });
      });
      list.append(btn);
    }
    projSec.append(list);
  } else {
    projSec.append(mk('div', '暂未发现托管项目，可直接输入名称新建空白技能。', 'st-muted-xs'));
  }

  const createRow = mk('div', null, 'st-env-input-row');
  const newNameInp = mk('input', null, 'st-input');
  newNameInp.id = 'st-env-new-skill-name';
  newNameInp.type = 'text';
  newNameInp.disabled = !canMutateEnv;
  newNameInp.placeholder = '输入新技能名称，如：报销单核查助手';
  const effWritable = canMutateEnv;
  const locked = Boolean(envState?.readonlyLocked) || Boolean(isReadOnlyConsumer);
  const createBtn = mk('button', '＋ 新建空白技能', 'st-btn st-btn-primary st-btn-xs');
  createBtn.type = 'button';
  createBtn.id = 'st-env-create-skill-btn';
  createBtn.disabled = !effWritable;
  createBtn.addEventListener('click', () => {
    if (!effWritable) return;
    const nm = String(newNameInp.value || '').trim();
    if (!nm) return;
    onCreateBlankSkill?.(nm);
  });
  createRow.append(newNameInp, createBtn);
  projSec.append(createRow);
  advFold.append(projSec);

  const dirSec = mk('div', null, 'st-env-section');
  dirSec.append(mk('div', '本地任意工程目录热切换', 'st-env-sec-title'));
  const dirRow = mk('div', null, 'st-env-input-row');
  const dirInp = mk('input', null, 'st-input');
  dirInp.id = 'st-env-custom-root';
  dirInp.type = 'text';
  dirInp.value = envState?.activeRoot || '';
  dirInp.placeholder = '输入本地工程目录路径…';
  dirInp.disabled = !canMutateEnv;
  const dirBtn = mk('button', '热切换目录', 'st-btn st-btn-xs');
  dirBtn.type = 'button';
  dirBtn.id = 'st-env-apply-root-btn';
  dirBtn.disabled = !canMutateEnv;
  dirBtn.addEventListener('click', () => {
    if (!canMutateEnv) return;
    const p = String(dirInp.value || '').trim();
    if (!p) return;
    applyEnvPatch({ lastWorkspaceRoot: p });
  });
  dirRow.append(dirInp, dirBtn);
  dirSec.append(dirRow);
  advFold.append(dirSec);

  const footSec = mk('div', null, 'st-env-section');
  const rwRow = mk('div', null, 'st-env-rw-row');
  const rwBtn = mk(
    'button',
    effWritable ? '当前可写 | 点击切换为只读浏览' : '当前只读 | 点击切换为可写模式',
    `st-btn st-btn-xs ${effWritable ? 'st-btn-emerald' : 'st-btn-amber'}`,
  );
  rwBtn.type = 'button';
  rwBtn.id = 'st-env-rw-toggle-btn';
  rwBtn.disabled = locked;
  if (locked) rwBtn.title = isReadOnlyConsumer ? '同事只读运行视角禁止切换读写模式' : '当前服务由 CLI --readonly 锁定只读模式';
  rwBtn.addEventListener('click', () => {
    if (locked) return;
    applyEnvPatch({ writable: !effWritable });
  });
  rwRow.append(rwBtn);
  footSec.append(rwRow);

  const appInfo = appStatus || envState?.appInstallStatus || null;
  const appCard = mk('div', null, 'st-env-app-box');
  if (appInfo?.installed) {
    appCard.append(
      mk('div', `桌面快捷应用已安装 (${appInfo.windowBackend || appInfo.platform || 'native'})`, 'st-env-sec-title'),
      mk('div', appInfo.appEntryPath || '', 'st-muted-xs'),
    );
  } else {
    appCard.append(
      mk('div', '尚未安装本机桌面快捷应用', 'st-env-sec-title'),
      mk('div', '对智能体说“帮我安装 Skill Family Studio 桌面应用”或运行下面命令：', 'st-muted-xs'),
    );
    const cmdRow = mk('div', null, 'st-env-input-row');
    const cmdCode = mk('code', 'npx skill-family-studio install-app', 'st-inline-code');
    const copyCmdBtn = mk('button', '复制', 'st-btn st-btn-xs');
    copyCmdBtn.type = 'button';
    copyCmdBtn.addEventListener('click', () => onCopyText?.('npx skill-family-studio install-app', copyCmdBtn));
    cmdRow.append(cmdCode, copyCmdBtn);
    appCard.append(cmdRow);
  }
  footSec.append(appCard);
  advFold.append(footSec);
  host.append(advFold);

  // 两步工作流扩展摘要与新手引导重播入口（同事只读视角严格隐藏）
  const closure = envState?.preEntryReadiness?.pluginClosure || null;
  if (closure || (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function')) {
    const pluginSec = mk('div', null, 'st-env-section');
    pluginSec.setAttribute('data-testid', 'env-popover-plugin-closure');
    if (closure) {
      const plugHead = mk('div', null, 'st-env-rw-row');
      const isOptionalMiss = closure.status === 'missing_required' || closure.status === 'missing_recommended';
      const missTotal = (closure.plugins || []).filter(p => !p.ok).length + (closure.companionClis || []).filter(c => !c.available).length;
      const plugTone = closure.status === 'no_host' ? 'amber' : 'emerald';
      const plugLabel = closure.status === 'no_host'
        ? '工作流扩展：待先安装智能体'
        : (isOptionalMiss
            ? `工作流扩展：${missTotal || 1} 项推荐扩展可按需补装（不阻断使用）`
            : '工作流扩展：已全部就绪');
      plugHead.append(createStatusBadgeNode(doc, plugLabel, plugTone, { withDot: true }));
      if (effWritable && (closure.status === 'no_host' || isOptionalMiss) && typeof onOpenSetupInstaller === 'function') {
        const goInstBtn = mk('button', closure.status === 'no_host' ? '前往一键安装' : '查看可选扩展', 'st-btn st-btn-xs');
        goInstBtn.type = 'button';
        goInstBtn.setAttribute('data-testid', 'env-popover-open-installer-btn');
        goInstBtn.addEventListener('click', () => onOpenSetupInstaller());
        plugHead.append(goInstBtn);
      }
      pluginSec.append(plugHead);
    }
    if (!isReadOnlyConsumer && typeof onReplayOnboarding === 'function') {
      const replayRow = mk('div', null, 'st-env-rw-row');
      const replayBtn = mk('button', '重新看新手引导', 'st-btn st-btn-xs');
      replayBtn.type = 'button';
      replayBtn.setAttribute('data-testid', 'onboarding-replay-btn');
      replayBtn.addEventListener('click', () => {
        onClose?.();
        onReplayOnboarding();
      });
      replayRow.append(replayBtn);
      pluginSec.append(replayRow);
    }
    host.append(pluginSec);
  }
}
