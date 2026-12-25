// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// 阶段④到阶段①对话闭环：动作收敛、结构化预填、幂等返工单、本地只读根因快析与局部溢出菜单。

import { t } from '../../i18n.mjs';

export const V019_ROOT_CAUSE_TIMEOUT_MS = 15000;
export const APPROVAL_REASON_MAX_UTF16_UNITS = 500;

export function normalizeActionReportPath(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('\0') || trimmed.includes('\\')) return null;
  if (/%[0-9a-fA-F]{2}/.test(trimmed)) return null;
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) return null;
  const rawSegments = trimmed.split('/');
  if (rawSegments.some(seg => seg === '..')) return null;
  const segments = rawSegments.filter(seg => seg !== '' && seg !== '.');
  if (segments.length < 2 || segments[0] !== '.runs') return null;
  return segments.join('/');
}

export function resolveDeclaredReportRecord({ statusPayload = null, snap = null, normalizedSuite = null, tsState = null } = {}) {
  const candidates = [
    statusPayload?.latestReceipt,
    statusPayload?.lastPassedReceipt,
    statusPayload?.lastRun,
    statusPayload?.runRecord,
    statusPayload?.latestRunRecord,
    tsState?.lastRunRecord,
    normalizedSuite?.runItems?.[0],
    snap?.testSuite?.runItems?.[0],
    snap?.testSuite?.latestReceipt,
    snap?.testSuite?.latestRun,
  ];
  let record = null;
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      record = candidate;
      break;
    }
  }
  if (!record) {
    return { record: null, hasDeclaredReportPath: false, reportPath: null, valid: false, reason: 'missing_report_path' };
  }
  if (!Object.hasOwn(record, 'reportPath')) {
    return { record, hasDeclaredReportPath: false, reportPath: null, valid: false, reason: 'missing_report_path' };
  }
  const raw = record.reportPath;
  if (typeof raw !== 'string' || !raw.trim()) {
    return { record, hasDeclaredReportPath: true, reportPath: null, valid: false, reason: 'missing_report_path' };
  }
  const normalized = normalizeActionReportPath(raw);
  if (!normalized) {
    return { record, hasDeclaredReportPath: true, reportPath: null, valid: false, reason: 'invalid_report_path' };
  }
  return { record, hasDeclaredReportPath: true, reportPath: normalized, valid: true, reason: null };
}

export function resolveRunContextFromSources(sources = {}) {
  const declared = resolveDeclaredReportRecord(sources);
  const record = declared.record;
  const runIdRaw = typeof record?.runId === 'string' ? record.runId.trim() : '';
  const caseIdRaw = typeof record?.caseId === 'string' ? record.caseId.trim() : '';
  return {
    ...declared,
    runId: runIdRaw || null,
    caseId: caseIdRaw || null,
    receipt: record,
  };
}

export function computeReturnSampleIdempotencyKey(runId, targetKey) {
  return JSON.stringify([String(runId ?? ''), String(targetKey ?? '')]);
}

function fnv1a32(text, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  const value = String(text ?? '');
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function deriveReturnSampleReturnId(idempotencyKey) {
  const key = String(idempotencyKey ?? '');
  const a = fnv1a32(`${key}#a`, 0x811c9dc5).toString(16).padStart(8, '0');
  const b = fnv1a32(`${key}#b`, 0x9e3779b9).toString(16).padStart(8, '0');
  const c = fnv1a32(`${key}#c`, 0x85ebca6b).toString(16).padStart(8, '0');
  const d = fnv1a32(`${key}#d`, 0xc2b2ae35).toString(16).padStart(8, '0');
  return `#RET-V019-${a}${b}${c}${d}`;
}

export function resolveActionTargetKey({ caseId = null, reportPath = null } = {}) {
  const cleanCaseId = typeof caseId === 'string' ? caseId.trim() : '';
  if (cleanCaseId) return { valid: true, kind: 'case', targetKey: cleanCaseId };
  const normalizedReport = normalizeActionReportPath(reportPath);
  if (normalizedReport) return { valid: true, kind: 'report', targetKey: normalizedReport };
  return { valid: false, kind: 'none', targetKey: null };
}

function defaultPrefillSummary(kind) {
  return kind === 'report'
    ? t('common.v019_prefill_report_summary_default')
    : t('common.v019_prefill_failure_summary_default');
}

function defaultPrefillNextStep(kind) {
  return kind === 'report'
    ? t('common.v019_prefill_next_step_report')
    : t('common.v019_prefill_next_step_failure');
}

export function buildV019PrefillText({
  kind = 'failure',
  repoId = '',
  runId = null,
  caseId = null,
  reportPath = null,
  failureSummary = '',
  nextStep = '',
} = {}) {
  const isReport = kind === 'report';
  const target = isReport
    ? (normalizeActionReportPath(reportPath) || reportPath || t('common.v019_prefill_missing'))
    : (String(caseId || '').trim() || normalizeActionReportPath(reportPath) || t('common.v019_prefill_missing'));
  const cleanSummary = String(failureSummary || '').trim() || defaultPrefillSummary(kind);
  const cleanNextStep = String(nextStep || '').trim() || defaultPrefillNextStep(kind);
  const runIdText = String(runId || '').trim() || t('common.v019_prefill_missing');
  const repoIdText = String(repoId || '').trim() || t('common.v019_prefill_missing');
  if (isReport) {
    return t('common.v019_prefill_report', {
      run_id: runIdText,
      report_target: target,
      repo_id: repoIdText,
      failure_summary: cleanSummary,
      next_step: cleanNextStep,
    });
  }
  return t('common.v019_prefill_failure', {
    run_id: runIdText,
    case_target: target,
    repo_id: repoIdText,
    failure_summary: cleanSummary,
    next_step: cleanNextStep,
  });
}

function collectQueue(state, cleanState, repoId) {
  const fromClean = cleanState?.release?.returnSamplesByRepo?.[repoId];
  if (Array.isArray(fromClean)) return fromClean;
  if (Array.isArray(state?.returnSamples)) return state.returnSamples;
  return [];
}

function commitQueue(state, cleanState, repoId, queue) {
  if (cleanState?.release) {
    if (!cleanState.release.returnSamplesByRepo || typeof cleanState.release.returnSamplesByRepo !== 'object') {
      cleanState.release.returnSamplesByRepo = {};
    }
    cleanState.release.returnSamplesByRepo[repoId] = queue;
  }
  if (state && (Array.isArray(state.returnSamples) || state.repoId === repoId || !state.repoId)) {
    state.returnSamples = queue;
  }
}

function findExistingQueueItem(queue, { idempotencyKey, returnId, runId, targetKey }) {
  return queue.find(item => item && (
    item.idempotencyKey === idempotencyKey
    || item.reworkKey === idempotencyKey
    || (returnId && item.returnId === returnId)
    || (item.runId === runId && item.targetKey === targetKey)
  )) || null;
}

function decorateQueueItem(item, meta) {
  if (!item || typeof item !== 'object') return item;
  if (item.idempotencyKey === meta.idempotencyKey && item.reworkKey === meta.idempotencyKey) return item;
  return {
    ...item,
    idempotencyKey: meta.idempotencyKey,
    reworkKey: meta.idempotencyKey,
    runId: meta.runId,
    targetKey: meta.targetKey,
  };
}

export function setStageOneComposerPrefill({ state, cleanState, text, onOpenTab }) {
  const dlg = cleanState?.dialogue || null;
  if (dlg) {
    dlg.composerText = String(text ?? '');
    dlg._v019PrefillPending = true;
  }
  if (state && state._cleanShell?.dialogue && state._cleanShell.dialogue !== dlg) {
    state._cleanShell.dialogue.composerText = String(text ?? '');
  }
  if (state) state.cleanTab = 'dialogue';
  if (typeof onOpenTab === 'function') onOpenTab('dialogue');
}

export function performV019SecondaryAction({ state, onOpenTab } = {}) {
  if (state) state.cleanTab = 'orchestration';
  if (typeof onOpenTab === 'function') onOpenTab('orchestration');
}

export async function performV019PrimaryAction({
  kind = 'failure',
  state,
  cleanState,
  tsState,
  repoId = '',
  caseId = null,
  reportPath = null,
  runId = null,
  failureSummary = '',
  nextStep = '',
  apiPost = null,
  onToast = null,
  onOpenTab = null,
} = {}) {
  const prefill = buildV019PrefillText({
    kind,
    repoId,
    runId,
    caseId,
    reportPath,
    failureSummary,
    nextStep,
  });
  setStageOneComposerPrefill({ state, cleanState, text: prefill, onOpenTab });

  const cleanRunId = typeof runId === 'string' ? runId.trim() : '';
  const target = resolveActionTargetKey({ caseId, reportPath });
  if (!cleanRunId || !target.valid) {
    return { prefilled: true, returnSample: null, created: false, reused: false, skippedReason: !cleanRunId ? 'missing_run_id' : 'missing_target_key' };
  }
  const idempotencyKey = computeReturnSampleIdempotencyKey(cleanRunId, target.targetKey);
  const returnId = deriveReturnSampleReturnId(idempotencyKey);
  const queue = [...collectQueue(state, cleanState, repoId)];
  const existing = findExistingQueueItem(queue, {
    idempotencyKey,
    returnId,
    runId: cleanRunId,
    targetKey: target.targetKey,
  });
  if (existing) {
    const decorated = decorateQueueItem(existing, { idempotencyKey, runId: cleanRunId, targetKey: target.targetKey });
    const nextQueue = queue.map(item => (item === existing ? decorated : item));
    commitQueue(state, cleanState, repoId, nextQueue);
    onToast?.(t('common.v019_return_sample_reused', { ret_id: decorated.returnId || returnId }), { tone: 'emerald' });
    return { prefilled: true, returnSample: decorated, created: false, reused: true };
  }

  const cleanSummary = String(failureSummary || '').trim() || defaultPrefillSummary(kind);
  const sampleSummary = t('common.v019_return_sample_summary', {
    target: target.targetKey,
    failure_summary: cleanSummary,
  });
  const localItem = {
    returnId,
    sampleId: target.targetKey.slice(0, 120),
    summary: sampleSummary.slice(0, 240),
    targetCat: t('common.v019_return_sample_target_cat'),
    targetStage: 'clarify',
    colleagueNote: sampleSummary.slice(0, 500),
    source: 'local',
    resolved: false,
    runId: cleanRunId,
    targetKey: target.targetKey,
    idempotencyKey,
    reworkKey: idempotencyKey,
  };
  let mergedItem = localItem;
  let nextQueue = queue;
  if (typeof apiPost === 'function') {
    try {
      const res = await apiPost('/api/studio/return-samples', {
        action: 'submit',
        repo: repoId || undefined,
        returnId,
        sampleId: localItem.sampleId,
        targetCat: localItem.targetCat,
        targetStage: 'clarify',
        summary: localItem.summary,
        colleagueNote: localItem.colleagueNote,
        source: 'local',
        runId: cleanRunId,
        targetKey: target.targetKey,
        idempotencyKey,
      });
      const meta = { idempotencyKey, runId: cleanRunId, targetKey: target.targetKey };
      const authoritative = res?.item ? decorateQueueItem(res.item, meta) : null;
      if (Array.isArray(res?.returnSamples)) {
        nextQueue = res.returnSamples.map(item => (item && item.returnId === returnId ? decorateQueueItem(item, meta) : item));
        if (!nextQueue.some(item => item && item.returnId === returnId)) nextQueue = [...nextQueue, authoritative || localItem];
      } else if (authoritative) {
        nextQueue = [...queue, authoritative];
      } else {
        nextQueue = [...queue, localItem];
      }
      mergedItem = authoritative || nextQueue.find(item => item && item.returnId === returnId) || localItem;
    } catch {
      onToast?.(t('common.v019_return_sample_failed'), { tone: 'warn' });
      return { prefilled: true, returnSample: null, created: false, reused: false, failed: true };
    }
  } else {
    nextQueue = [...queue, localItem];
  }
  commitQueue(state, cleanState, repoId, nextQueue);
  onToast?.(t('common.v019_return_sample_created', { ret_id: mergedItem.returnId || returnId }), { tone: 'emerald' });
  return { prefilled: true, returnSample: mergedItem, created: true, reused: false };
}

const OTHER_ROOT_CAUSE_CATEGORY = Object.freeze({
  code: 'other',
  get label() { return t('common.v019_root_cause_category_other'); },
  get step() { return t('common.v019_root_cause_step_other'); },
});

const ROOT_CAUSE_PATTERNS = Object.freeze([
  { code: 'assertion', re: /assert|expected|actual|strictEqual|deepStrictEqual|ERR_ASSERTION/i, get label() { return t('common.v019_root_cause_category_assertion'); }, get step() { return t('common.v019_root_cause_step_assertion'); } },
  { code: 'timeout', re: /timeout|timed out|ETIMEDOUT|exceeded/i, get label() { return t('common.v019_root_cause_category_timeout'); }, get step() { return t('common.v019_root_cause_step_timeout'); } },
  { code: 'module', re: /cannot find module|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ENOENT|module not found/i, get label() { return t('common.v019_root_cause_category_module'); }, get step() { return t('common.v019_root_cause_step_module'); } },
  { code: 'syntax', re: /syntaxerror|typeerror|referenceerror|ERR_|unhandled|exception/i, get label() { return t('common.v019_root_cause_category_syntax'); }, get step() { return t('common.v019_root_cause_step_syntax'); } },
  { code: 'permission', re: /EACCES|EPERM|permission|forbidden|denied|403/i, get label() { return t('common.v019_root_cause_category_permission'); }, get step() { return t('common.v019_root_cause_step_permission'); } },
  { code: 'network', re: /ECONNREFUSED|ENOTFOUND|network|fetch failed|socket/i, get label() { return t('common.v019_root_cause_category_network'); }, get step() { return t('common.v019_root_cause_step_network'); } },
]);

export function buildLocalRootCauseReport({ failedItems = [], stderrHighlights = [], logs = [] } = {}) {
  const lines = [];
  for (const fi of Array.isArray(failedItems) ? failedItems : []) {
    const title = fi?.suiteName ? `${fi.suiteName} / ${fi.title || ''}` : String(fi?.title || '');
    if (title.trim()) lines.push(title.trim());
    for (const extra of [fi?.errorCode, fi?.errorSummary, fi?.stackTop]) {
      if (extra) lines.push(String(extra));
    }
  }
  for (const line of Array.isArray(stderrHighlights) ? stderrHighlights : []) {
    if (line) lines.push(String(line));
  }
  for (const chunk of Array.isArray(logs) ? logs : (typeof logs === 'string' ? [logs] : [])) {
    for (const line of String(chunk || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) lines.push(trimmed);
    }
  }
  const normalizedLines = [...new Set(lines.map(line => line.slice(0, 400)))];
  const categoryCounts = new Map();
  const categorySamples = new Map();
  for (const line of normalizedLines) {
    let matched = null;
    for (const pattern of ROOT_CAUSE_PATTERNS) {
      if (pattern.re.test(line)) {
        matched = pattern;
        break;
      }
    }
    const code = matched ? matched.code : 'other';
    categoryCounts.set(code, (categoryCounts.get(code) || 0) + 1);
    if (!categorySamples.has(code)) categorySamples.set(code, []);
    const samples = categorySamples.get(code);
    if (samples.length < 3) samples.push(line.slice(0, 160));
  }
  const orderedCodes = [
    ...ROOT_CAUSE_PATTERNS.map(p => p.code),
    'other',
  ].filter(code => categoryCounts.get(code) > 0);
  const categories = orderedCodes.map(code => {
    const pattern = ROOT_CAUSE_PATTERNS.find(p => p.code === code) || OTHER_ROOT_CAUSE_CATEGORY;
    return {
      code,
      count: categoryCounts.get(code) || 0,
      samples: categorySamples.get(code) || [],
      label: pattern.label,
      step: pattern.step,
    };
  });
  const top = categories[0] || null;
  return {
    source: 'local-rules',
    deterministic: true,
    readOnly: true,
    rulesEvaluated: ROOT_CAUSE_PATTERNS.length + 1,
    inputLineCount: normalizedLines.length,
    failedCount: Array.isArray(failedItems) ? failedItems.length : 0,
    categories,
    topCategory: top?.code || 'empty',
    suggestedNextStep: top?.step || OTHER_ROOT_CAUSE_CATEGORY.step,
    topLabel: top?.label || OTHER_ROOT_CAUSE_CATEGORY.label,
  };
}

export async function runRootCauseQuickAnalysis(input = {}, { timeoutMs = V019_ROOT_CAUSE_TIMEOUT_MS } = {}) {
  const limit = Number(timeoutMs);
  if (!Number.isFinite(limit) || limit <= 0) {
    const err = new Error('ROOT_CAUSE_TIMEOUT');
    err.code = 'ROOT_CAUSE_TIMEOUT';
    throw err;
  }
  const report = buildLocalRootCauseReport(input);
  return await Promise.resolve(report);
}

export function validateApprovalReasonDraft(rawValue) {
  const raw = typeof rawValue === 'string' ? rawValue : '';
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.includes('\n')) {
    return { ok: false, code: 'approval_reason_multiline', messageKey: 'common.v019_approval_reason_multiline', message: t('common.v019_approval_reason_multiline'), normalized, reason: null };
  }
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    return { ok: true, code: null, messageKey: null, message: null, normalized, reason: null };
  }
  if (trimmed.length > APPROVAL_REASON_MAX_UTF16_UNITS) {
    return { ok: false, code: 'approval_reason_too_long', messageKey: 'common.v019_approval_reason_too_long', message: t('common.v019_approval_reason_too_long'), normalized, reason: null };
  }
  return { ok: true, code: null, messageKey: null, message: null, normalized, reason: normalized };
}

function buildActionBar({ mk, testBtn, kind, context, payload, testIdPrefix }) {
  const bar = mk('div', null, 'st-graph-controls st-v019-action-bar');
  bar.setAttribute('data-testid', `${testIdPrefix}-actions`);
  bar.dataset.v019ActionCount = '3';
  const primaryLabel = kind === 'report'
    ? t('common.v019_report_primary_btn')
    : t('common.v019_failure_primary_btn');
  const secondaryLabel = t('common.v019_secondary_btn');
  const auxLabel = t('common.v019_aux_root_cause_btn');

  const runPrimary = () => {
    void performV019PrimaryAction({
      kind,
      state: context?.state,
      cleanState: context?.cleanState,
      tsState: context?.tsState,
      repoId: context?.repoId,
      caseId: payload?.caseId || null,
      reportPath: payload?.reportPath || null,
      runId: payload?.runId || null,
      failureSummary: payload?.failureSummary || '',
      nextStep: payload?.nextStep || '',
      apiPost: context?.apiPost || null,
      onToast: context?.onToast || null,
      onOpenTab: context?.onOpenTab || null,
    });
  };
  const runSecondary = () => {
    performV019SecondaryAction({
      state: context?.state,
      onOpenTab: context?.onOpenTab || null,
    });
  };

  const primaryBtn = testBtn(primaryLabel, `${testIdPrefix}-primary-btn`, 'st-btn st-btn-xs', runPrimary);
  const secondaryBtn = testBtn(secondaryLabel, `${testIdPrefix}-secondary-btn`, 'st-btn st-btn-xs', runSecondary);
  const auxBtn = testBtn(auxLabel, `${testIdPrefix}-root-cause-btn`, 'st-btn st-btn-xs', () => {
    void (async () => {
      resultHost.replaceChildren();
      const running = mk('div', t('common.v019_root_cause_running'), 'st-muted-xs');
      resultHost.append(running);
      let result = null;
      let degraded = false;
      try {
        result = await runRootCauseQuickAnalysis(
          payload?.rootCauseInput || {},
          { timeoutMs: context?.rootCauseTimeoutMs ?? V019_ROOT_CAUSE_TIMEOUT_MS },
        );
      } catch {
        degraded = true;
      }
      resultHost.replaceChildren();
      resultHost.append(renderRootCauseResultCard({
        mk,
        testBtn,
        kind,
        result,
        degraded,
        labels: { primaryLabel, secondaryLabel },
        onPrimary: runPrimary,
        onSecondary: runSecondary,
      }));
    })();
  });
  const resultHost = mk('div', null, 'st-wb-section-stack st-v019-root-cause-host');
  resultHost.setAttribute('data-testid', `${testIdPrefix}-root-cause-host`);
  bar.append(primaryBtn, secondaryBtn, auxBtn, resultHost);
  return { bar, resultHost, primaryBtn, secondaryBtn, auxBtn };
}

export function renderRootCauseResultCard({ mk, kind = 'failure', result = null, degraded = false, labels = {}, onPrimary = null, onSecondary = null }) {
  const card = mk('div', null, 'st-wb-subcard st-v019-root-cause-result');
  card.setAttribute('data-testid', 'tests-v019-root-cause-result-card');
  card.append(mk('strong', t('common.v019_root_cause_title'), 'st-primary-title'));
  if (degraded || !result) {
    const degradedEl = mk('div', t('common.v019_root_cause_degraded'), 'st-wb-inline-error');
    degradedEl.setAttribute('data-testid', 'tests-v019-root-cause-degraded');
    card.append(degradedEl);
  } else if (!Array.isArray(result.categories) || result.categories.length === 0) {
    card.append(mk('div', t('common.v019_root_cause_empty'), 'st-muted-xs'));
  } else {
    const itemsText = result.categories
      .map(item => t('common.v019_root_cause_item', { label: item.label, count: item.count }))
      .join('，');
    card.append(mk('div', t('common.v019_root_cause_summary', { count: result.rulesEvaluated, items: itemsText }), 'st-muted-xs'));
    for (const category of result.categories.slice(0, 5)) {
      const line = mk('div', t('common.v019_root_cause_item', { label: category.label, count: category.count }), 'st-muted-xs st-tabular');
      line.setAttribute('data-root-cause-code', category.code);
      card.append(line);
      for (const sample of (category.samples || []).slice(0, 2)) {
        card.append(mk('div', sample, 'st-muted-xs st-tests-error-detail'));
      }
    }
    card.append(mk('div', t('common.v019_root_cause_next_step', { step: result.suggestedNextStep }), 'st-muted-xs'));
  }
  card.append(mk('div', t('common.v019_root_cause_hint'), 'st-muted-xs'));
  const exits = mk('div', null, 'st-graph-controls st-v019-root-cause-exits');
  exits.setAttribute('data-testid', 'tests-v019-root-cause-exits');
  const primaryLabel = labels.primaryLabel || (kind === 'report'
    ? t('common.v019_report_primary_btn')
    : t('common.v019_failure_primary_btn'));
  const secondaryLabel = labels.secondaryLabel || t('common.v019_secondary_btn');
  if (typeof onPrimary === 'function') exits.append(createSimpleButton(mk, primaryLabel, 'tests-v019-root-cause-primary-btn', onPrimary));
  if (typeof onSecondary === 'function') exits.append(createSimpleButton(mk, secondaryLabel, 'tests-v019-root-cause-secondary-btn', onSecondary));
  card.append(exits);
  return card;
}

function createSimpleButton(mk, label, testId, onClick) {
  const btn = mk('button', label, 'st-btn st-btn-xs');
  btn.type = 'button';
  if (testId) btn.setAttribute('data-testid', testId);
  btn.addEventListener('click', onClick);
  return btn;
}

export function mountV019FailureActions({ mk, testBtn, card, parsed, tsState, curRepoId, context }) {
  if (!card) return null;
  const failedItems = Array.isArray(parsed?.failedItems) ? parsed.failedItems : [];
  const stderrHighlights = Array.isArray(parsed?.stderrHighlights) ? parsed.stderrHighlights : [];
  const firstFailed = failedItems[0] || null;
  const runContext = typeof context?.getRunContext === 'function'
    ? context.getRunContext()
    : (context?.runContext || {});
  const caseId = String(firstFailed?.caseId || runContext?.caseId || '').trim() || null;
  const reportPath = runContext?.valid ? runContext.reportPath : null;
  const runId = runContext?.runId || null;
  const failureSummary = firstFailed
    ? `${firstFailed.suiteName ? `${firstFailed.suiteName} / ` : ''}${firstFailed.title || ''}${firstFailed.errorSummary ? ` | ${String(firstFailed.errorSummary).split('\n')[0]}` : ''}`.slice(0, 240)
    : (stderrHighlights[0] || '').slice(0, 240);
  const logs = [
    ...(Array.isArray(tsState?.consoleLogs) ? tsState.consoleLogs : []),
  ];
  const rootCauseInput = {
    failedItems,
    stderrHighlights,
    logs,
  };
  const { bar } = buildActionBar({
    mk,
    testBtn,
    kind: 'failure',
    context: { ...context, repoId: context?.repoId || curRepoId },
    payload: { caseId, reportPath, runId, failureSummary, rootCauseInput },
    testIdPrefix: 'tests-v019-failure',
  });
  card.append(bar);
  return bar;
}

export function mountV019ReportActions({ mk, testBtn, card, context, reportPath, runId = null }) {
  if (!card) return null;
  const { bar } = buildActionBar({
    mk,
    testBtn,
    kind: 'report',
    context,
    payload: {
      caseId: null,
      reportPath,
      runId,
      failureSummary: t('common.v019_prefill_report_summary_default'),
      rootCauseInput: { failedItems: [], stderrHighlights: [], logs: [] },
    },
    testIdPrefix: 'tests-v019-report',
  });
  card.append(bar);
  return bar;
}

export function renderTestsPanelLocalOverflowMenu({ mk, canDispatch = false, onOpenReworkDialog = null, defaultStage = 'design', defaultReason = '' } = {}) {
  if (!canDispatch || typeof onOpenReworkDialog !== 'function') return null;
  const wrap = mk('div', null, 'st-graph-controls st-tests-panel-overflow');
  wrap.setAttribute('data-testid', 'tests-panel-local-overflow');
  const trigger = mk('button', t('common.v019_panel_more_btn'), 'st-btn st-btn-xs');
  trigger.type = 'button';
  trigger.setAttribute('data-testid', 'tests-panel-overflow-btn');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const menu = mk('div', null, 'st-tests-panel-overflow-menu');
  menu.setAttribute('data-testid', 'tests-panel-overflow-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const item = mk('button', t('common.v019_panel_rework_entry'), 'st-btn st-btn-xs');
  item.type = 'button';
  item.setAttribute('data-testid', 'tests-return-to-design-btn');
  item.setAttribute('role', 'menuitem');
  item.title = t('tests.return_requirement_design');
  item.addEventListener('click', () => {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    onOpenReworkDialog({ defaultStage, defaultReason });
  });
  menu.append(item);
  trigger.addEventListener('click', () => {
    menu.hidden = !menu.hidden;
    trigger.setAttribute('aria-expanded', String(!menu.hidden));
  });
  wrap.append(trigger, menu);
  return wrap;
}
