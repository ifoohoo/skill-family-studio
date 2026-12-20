// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

/**
 * 受控白名单工序执行与首轮双检右侧抽屉组件。
 */

import {
  createResilientEventSource,
  createStatusBadgeNode,
} from '../tri-shell-state.mjs';
import { createDomHelpers } from './shared.mjs';

const DRAWER_ACTION_META = [
  { id: 'artifact_validate', label: '图谱与链接校验 (artifact-graph validate)', idePrompt: '请在当前仓库根目录运行 `npx artifact-graph validate --root .`，逐条修复图谱结构或注解问题。' },
  { id: 'version_lock_refresh', label: '刷新追溯版本锁 (version-lock refresh)', idePrompt: '请在当前仓库根目录运行 `npx artifact-graph version-lock refresh --all --root . && npx artifact-graph version-lock audit --root . --strict-missing-lock`。' },
  { id: 'semantic_triage', label: '语义变更分流体检 (semantic triage)', idePrompt: '请在当前仓库运行 `npx artifact-graph triage --root .`，对纯润色改动自动刷锁，对实质语义改动同步下游规格与测试。' },
  { id: 'sft_validate_plan', label: '测试方案与收据核验 (sft-test-plan / sft-runs)', idePrompt: '请调用 `skill-family-test` 核验当前仓库的 `artifacts/tests/sft-test-plan.json` 与 `sft-runs.json` 证据摘要。' },
  { id: 'sop_reverse_preview', label: 'SOP 草稿逆推预演 (sop-reverse)', idePrompt: '请调用 `user-story` 的 `sop-reverse.mjs` 将当前对话或草稿逆推为规范化的需求、用户故事与 GWT 场景剧本。' },
  { id: 'dsh_headless_trial', label: '无头隔离沙箱最小样例试跑（DeepSeek Harness）', idePrompt: '请在隔离临时沙箱调用 `skill-family-execution-driver` 执行最小样例试跑并核对 SessionTraceBundle 封存摘要。' },
  { id: 'foundation_core_check', label: 'Foundation 闭世界与受管文件锁核验 (coreCheck)', idePrompt: '请在当前仓库排查 Foundation 闭世界与受管文件锁发现项并完成修复。' },
  { id: 'project_synth', label: '工程配置合成 (projen synth)', idePrompt: '请在当前仓库核对 .projenrc.js 配置并执行 synth 同步派生文件。' },
  { id: 'foundation_relock', label: '受管文件摘要重锁 (runRelock)', idePrompt: '请在当前仓库核对受管文件变更并刷新 skill-family.managed-file-lock.json。' },
  { id: 'deps_install_controlled', label: '受控依赖安装 (pnpm/npm install，需人工确认)', idePrompt: '请在当前仓库核对 package.json 与锁文件后完成受控依赖安装。', requiresSecondaryHitl: true },
  { id: 'public_package_build', label: '公开包与产物构建 (scripts.build)', idePrompt: '请在当前仓库修复构建报错并验证 scripts.build 通过。' },
  { id: 'docs_site_check', label: '公开文档站三项只读检查（隔离目录预演）', idePrompt: '请结合 skill-family-docs-check-site 修复公开文档站校验发现的问题。' },
  { id: 'docs_site_refresh_lock', label: '刷新公开文档站覆盖锁（需人工确认）', idePrompt: '请在完成文档站正文核对后刷新文档站覆盖锁。', requiresSecondaryHitl: true },
  { id: 'skill_family_audit', label: '独立规范审计 (skill-family-audit)', idePrompt: '请逐条核对 skill-family-audit 输出的规范发现项并定位职责归属。' },
];

function findDrawerIdePrompt(actionId) {
  return DRAWER_ACTION_META.find(a => a.id === actionId)?.idePrompt || '';
}

export function createExecDrawerRefreshCoordinator({ maxCompleted = 64 } = {}) {
  const limit = Number.isInteger(maxCompleted) && maxCompleted > 0 ? maxCompleted : 64;
  let refreshEpoch = 0;
  const inFlightRefreshByRunId = new Map();
  const refreshedRunIds = new Set();

  function resetForRepoSwitch() {
    refreshEpoch += 1;
    inFlightRefreshByRunId.clear();
    refreshedRunIds.clear();
  }

  function addCompleted(runId) {
    if (refreshedRunIds.has(runId)) {
      refreshedRunIds.delete(runId);
    }
    refreshedRunIds.add(runId);
    if (refreshedRunIds.size > limit) {
      const oldestKey = refreshedRunIds.values().next().value;
      if (oldestKey !== undefined) refreshedRunIds.delete(oldestKey);
    }
  }

  function triggerRefresh(runId, refreshFn) {
    if (typeof runId !== 'string' || !runId.trim()) {
      if (typeof refreshFn !== 'function') return Promise.resolve();
      try {
        return Promise.resolve(refreshFn());
      } catch (err) {
        return Promise.reject(err);
      }
    }
    if (refreshedRunIds.has(runId)) {
      return Promise.resolve({ skipped: true, reason: 'already_refreshed' });
    }
    if (inFlightRefreshByRunId.has(runId)) {
      return inFlightRefreshByRunId.get(runId);
    }
    const capturedEpoch = refreshEpoch;
    let p;
    p = Promise.resolve()
      .then(() => (typeof refreshFn === 'function' ? refreshFn() : undefined))
      .then(result => {
        if (capturedEpoch === refreshEpoch) {
          addCompleted(runId);
        }
        return result;
      })
      .finally(() => {
        if (capturedEpoch === refreshEpoch && inFlightRefreshByRunId.get(runId) === p) {
          inFlightRefreshByRunId.delete(runId);
        }
      });
    inFlightRefreshByRunId.set(runId, p);
    return p;
  }

  function getInFlight(runId) {
    return typeof runId === 'string' && runId.trim()
      ? (inFlightRefreshByRunId.get(runId) || null)
      : null;
  }

  function getState() {
    return {
      refreshEpoch,
      inFlightCount: inFlightRefreshByRunId.size,
      refreshedCount: refreshedRunIds.size,
      hasRefreshed: id => refreshedRunIds.has(id),
    };
  }

  return {
    resetForRepoSwitch,
    addCompleted,
    triggerRefresh,
    getInFlight,
    getState,
  };
}

const defaultExecRefreshCoordinator = createExecDrawerRefreshCoordinator();
const activeRepoByCoordinator = new WeakMap();
let execRunSeq = 0;

function syncCoordinatorRepo(coordinator, repoId, state) {
  const normalizedRepoId = repoId ?? null;
  const prevRepoId = activeRepoByCoordinator.has(coordinator) ? activeRepoByCoordinator.get(coordinator) : null;
  if (prevRepoId !== null && normalizedRepoId !== null && prevRepoId !== normalizedRepoId) {
    coordinator.resetForRepoSwitch();
    if (state) state.execRunId = null;
  }
  if (normalizedRepoId !== null) {
    activeRepoByCoordinator.set(coordinator, normalizedRepoId);
  }
}

function buildExecCloseMeta(coordinator, runId) {
  const inFlightPromise = runId ? coordinator.getInFlight(runId) : null;
  const alreadyRefreshed = Boolean(runId && coordinator.getState().hasRefreshed(runId));
  return {
    runId: runId || null,
    refreshCoordinator: coordinator,
    inFlightPromise,
    alreadyRefreshed,
    skipRefresh: Boolean(alreadyRefreshed || inFlightPromise),
  };
}

export function mountExecutionDrawer(drawerHost, opts = {}) {
  const {
    doc = document,
    state,
    repoId,
    writable = true,
    apiJson,
    refreshCoordinator = defaultExecRefreshCoordinator,
    onStateChange = () => {},
    onCopyText = null,
    onRefreshRepo = null,
    onClose = null,
    onToast = null,
  } = opts;
  const { mk, label } = createDomHelpers(doc);

  const normalizedRepoId = repoId ?? null;
  syncCoordinatorRepo(refreshCoordinator, normalizedRepoId, state);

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
    const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
    state.execDrawerOpen = false;
    onStateChange();
    const restoreTriggerFocus = () => {
      if (!returnKey) return;
      const targetBtn = doc?.querySelector?.(`button.st-wb-slice-cell[data-slice-cell="${returnKey}"]`);
      targetBtn?.focus?.({ preventScroll: true });
    };
    restoreTriggerFocus();
    if (typeof onClose === 'function') {
      Promise.resolve(onClose(closeMeta)).finally(restoreTriggerFocus);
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
    state.execRemoveOrphans = false;
    state.execIdePrompt = findDrawerIdePrompt(sel.value);
    if (state.execStatus !== 'running') {
      state.execStatus = 'idle';
      state.execRunId = null;
      state.execLogs = [];
      state.execDeterministic = null;
      state.execIndependentReview = null;
      state.execValidationSummary = null;
    }
    onStateChange();
  });
  actionBox.append(sel);
  aside.append(actionBox);

  if (state.execActionId === 'version_lock_refresh') {
    const orphanBox = mk('div', null, 'st-wb-field');
    const orphanLabel = mk('label', null, 'st-wb-check-label');
    const orphanChk = mk('input');
    orphanChk.type = 'checkbox';
    orphanChk.id = 'st-exec-remove-orphans';
    orphanChk.setAttribute('data-testid', 'exec-remove-orphans-checkbox');
    orphanChk.checked = Boolean(state.execRemoveOrphans);
    orphanChk.disabled = !writable || state.execStatus === 'running';
    orphanChk.addEventListener('change', () => {
      state.execRemoveOrphans = orphanChk.checked;
      onStateChange();
    });
    orphanLabel.append(orphanChk, mk('span', '同步清理已删除节点或关系的孤立版本锁（--remove-orphans）'));
    orphanBox.append(orphanLabel);
    aside.append(orphanBox);
  }
  if (state.execActionId === 'skill_family_audit') {
    const modeBox = mk('div', null, 'st-wb-field');
    modeBox.append(label('审计模式', 'st-exec-audit-mode'));
    const modeSel = mk('select', null, 'st-select');
    modeSel.id = 'st-exec-audit-mode';
    modeSel.setAttribute('data-testid', 'exec-audit-mode-select');
    for (const [val, txt] of [['conformance', '规范符合性审计 (conformance)'], ['release', '发布门禁审计 (release)']]) {
      const o = mk('option', txt);
      o.value = val;
      if ((state.execAuditMode || 'conformance') === val) o.selected = true;
      modeSel.append(o);
    }
    modeSel.addEventListener('change', () => {
      state.execAuditMode = modeSel.value;
    });
    modeBox.append(modeSel);
    aside.append(modeBox);
  }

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
    const currentRunId = `exec-run-${++execRunSeq}`;
    state.execRunId = currentRunId;
    state.execStatus = 'running';
    state.execLogs = ['正在申请一次性确认令牌并启动受控工序…\n'];
    state.execValidationSummary = null;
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
          params: (() => {
            const p = {};
            if (state.execActionId === 'version_lock_refresh' && state.execRemoveOrphans) p.removeOrphans = true;
            if (state.execActionId === 'deps_install_controlled' || state.execActionId === 'docs_site_refresh_lock') p.hitlConfirmed = true;
            if (state.execActionId === 'skill_family_audit') p.auditMode = state.execAuditMode || 'conformance';
            return p;
          })(),
        }),
      });
      state.execJobId = started.jobId;
      state.execIdePrompt = started.idePrompt;
      if (typeof EventSource !== 'undefined') {
        if (state._execSse) { try { state._execSse.close(); } catch {} }
        const parseSseJson = ev => {
          try { return JSON.parse(ev.data || '{}'); } catch { return {}; }
        };
        const es = createResilientEventSource(started.streamUrl, {
          terminalEvents: ['done'],
          events: {
            stdout: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(d.text);
              onStateChange();
            },
            stderr: ev => {
              const d = parseSseJson(ev);
              if (d.text) state.execLogs.push(`[stderr] ${d.text}`);
              onStateChange();
            },
            dual_check: ev => {
              const d = parseSseJson(ev);
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              onStateChange();
            },
            done: async ev => {
              const d = parseSseJson(ev);
              state.execStatus = d.status || 'succeeded';
              state.execValidationSummary = d.validationSummary || null;
              state.execDeterministic = d.deterministicCheck || state.execDeterministic;
              state.execIndependentReview = d.independentReview || state.execIndependentReview;
              state._execSse = null;
              onStateChange();
              if (state.execStatus === 'succeeded') {
                onToast?.(`✓ ${d.summary || '工序执行完成'}`, { tone: 'emerald' });
                if (state.repoId && normalizedRepoId && state.repoId !== normalizedRepoId) {
                  syncCoordinatorRepo(refreshCoordinator, state.repoId, state);
                  return;
                }
                await refreshCoordinator.triggerRefresh(currentRunId, () => onRefreshRepo?.());
              } else {
                onToast?.(d.summary || '工序校验未通过', { tone: 'warn' });
              }
            },
          },
          onReconnecting: ({ attempt, maxRetries }) => {
            state.execLogs.push(`[重连 ${attempt}/${maxRetries}] 正在按断点续接工序日志…\n`);
            onStateChange();
          },
          onExhausted: () => {
            if (state.execStatus === 'running') state.execStatus = 'failed';
            state._execSse = null;
            onStateChange();
          },
        });
        state._execSse = es;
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

  const logsText = state.execLogs.join('');
  if (
    state.execStatus === 'failed'
    && state.execActionId === 'version_lock_refresh'
    && !state.execRemoveOrphans
    && /orphan_lock/i.test(logsText)
  ) {
    const hintBox = mk(
      'div',
      '检测到已删除节点或关系残留的孤立版本锁（orphan_lock）；请勾选上方「同步清理已删除节点或关系的孤立版本锁（--remove-orphans）」后再次执行。',
      'st-wb-inline-error',
    );
    hintBox.setAttribute('role', 'alert');
    hintBox.setAttribute('data-testid', 'exec-orphan-lock-hint');
    aside.append(hintBox);
  }

  const rawValidationSummary = state.execActionId === 'artifact_validate' && state.execValidationSummary
    && typeof state.execValidationSummary === 'object'
    ? state.execValidationSummary
    : null;
  const validateBlocking = Array.isArray(rawValidationSummary?.blockingIssues)
    ? rawValidationSummary.blockingIssues
    : [];
  const validateWarnings = Array.isArray(rawValidationSummary?.warningGroups)
    ? rawValidationSummary.warningGroups
    : [];
  const validateParseError = rawValidationSummary?.parseError
    ? String(rawValidationSummary.parseError)
    : '';
  const validateStderrText = rawValidationSummary?.stderrText
    ? String(rawValidationSummary.stderrText)
    : '';
  const hasValidateSummary = Boolean(rawValidationSummary && (
    Array.isArray(rawValidationSummary.blockingIssues)
    || Array.isArray(rawValidationSummary.warningGroups)
    || validateParseError
    || validateStderrText
    || Number.isFinite(rawValidationSummary.blockingCount)
    || Number.isFinite(rawValidationSummary.warningCount)
  ));

  if (hasValidateSummary) {
    const summaryBlock = mk('div', null, 'st-wb-subcard');
    summaryBlock.setAttribute('data-testid', 'exec-validate-summary');
    summaryBlock.append(mk('div', '结构化校验分层结果', 'st-muted-xs'));
    const blockingLines = [];
    for (const issue of validateBlocking) {
      const code = String(issue?.code || 'UNKNOWN');
      const loc = `${issue?.path || 'artifact-graph validate'}:${issue?.line || 1}`;
      const msg = String(issue?.message || '');
      blockingLines.push(`[ERROR] ${code} ${loc} ${msg}`.trim());
    }
    if (validateParseError && !blockingLines.some(line => line.includes(validateParseError))) {
      blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_PARSE_ERROR artifact-graph validate:1 ${validateParseError}`);
    }
    if (validateStderrText && !blockingLines.some(line => line.includes(validateStderrText))) {
      blockingLines.push(`[ERROR] ARTIFACT_VALIDATE_STDERR stderr:1 ${validateStderrText}`);
    }
    if (blockingLines.length > 0) {
      const blockingList = mk('div', null, 'st-wb-field');
      blockingList.setAttribute('data-testid', 'exec-validate-blocking-list');
      blockingList.setAttribute('role', 'alert');
      blockingList.append(mk('div', `阻断错误（${blockingLines.length} 条，默认全部展开）`, 'st-muted-xs'));
      for (const line of blockingLines) {
        blockingList.append(mk('div', line, 'st-muted-xs st-tabular'));
      }
      summaryBlock.append(blockingList);
    }
    if (validateWarnings.length > 0) {
      const warningFold = mk('details', null, 'st-page-diagnostics-fold');
      warningFold.setAttribute('data-testid', 'exec-validate-warnings-fold');
      const warningTotal = validateWarnings.reduce((sum, group) => sum + (Number(group?.count) || 0), 0)
        || (Number(rawValidationSummary.warningCount) || 0);
      warningFold.append(mk('summary', `非阻断提醒共 ${warningTotal} 条（${validateWarnings.length} 类，默认折叠）`));
      const warningBody = mk('div', null, 'st-page-diagnostics-body');
      for (const group of validateWarnings) {
        const code = String(group?.code || 'UNKNOWN');
        const count = Number(group?.count) || 0;
        const samples = Array.isArray(group?.samples) ? group.samples : [];
        warningBody.append(mk('div', `${code} ×${count}`, 'st-muted-xs st-tabular'));
        for (const sample of samples) {
          warningBody.append(mk('div', `  ${sample}`, 'st-muted-xs'));
        }
      }
      warningFold.append(warningBody);
      summaryBlock.append(warningFold);
    }
    aside.append(summaryBlock);
  }

  // 实时日志终端
  const logCard = mk('div', null, 'st-wb-log-wrap');
  logCard.append(mk('div', '实时流式执行日志', 'st-muted-xs'));
  const pre = mk('pre', state.execLogs.length > 0 ? state.execLogs.join('') : '等待确认后启动流式输出…', 'st-exec-log');
  const useRawLogFold = Boolean(
    hasValidateSummary
    && !validateParseError
    && rawValidationSummary?.rawTruncated !== true
    && Array.isArray(rawValidationSummary?.blockingIssues)
    && Array.isArray(rawValidationSummary?.warningGroups),
  );
  if (useRawLogFold) {
    const rawLogFold = mk('details', null, 'st-page-diagnostics-fold');
    rawLogFold.setAttribute('data-testid', 'exec-raw-log-fold');
    rawLogFold.append(mk('summary', '查看完整原始日志'));
    rawLogFold.append(pre);
    logCard.append(rawLogFold);
  } else {
    logCard.append(pre);
  }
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
      const closeMeta = buildExecCloseMeta(refreshCoordinator, state.execRunId || null);
      state.execDrawerOpen = false;
      onStateChange();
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
      onClose?.(closeMeta);
    });
    footer.append(sendSessionBtn);
  } else {
    footer.append(mk('span', '当前处于只读模式（--readonly），仅支持浏览日志；移除只读参数后可由智能体直接执行修订。', 'st-muted-xs'));
  }
  aside.append(footer);

  drawerHost.append(aside);
}
