// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 4 物理隔离盲测（mkdtemp 零先验体验/文档可用性走查）启动与 sft-runs.json 结构化归档折叠卡片。

import { createDom } from './shared-dom.mjs';

export function renderIsolatedBlindwalkCard(doc, {
  state,
  tsState,
  curRepoId,
  writable,
  reviewGateBlocked = false,
  reviewGateCount = 0,
  apiPost,
  onToast,
  onRefreshRepo,
  remountTestsIfActive,
}) {
  if (!writable || typeof apiPost !== 'function') return null;
  const { mk, badge, testBtn } = createDom(doc);
  const gateTip = `本轮尚有 ${reviewGateCount || '待审'} 项方案未审阅签收，请先完成 ② 方案审阅后再启动或归档隔离盲测`;

  const fold = mk('details', null, 'st-card st-page-diagnostics-fold');
  fold.setAttribute('data-testid', 'tests-isolated-blindwalk-fold');
  fold.setAttribute('data-preserve-key', 'tests-isolated-blindwalk-fold');
  fold.append(mk('summary', '物理隔离体验盲测与文档可用性走查（零先验 mkdtemp 沙箱）'));

  const body = mk('div', null, 'st-page-diagnostics-body st-focus-stack');
  body.append(mk(
    'div',
    '在仓外独立临时目录（仅暴露公开说明或目标入口，物理隔离源码与设计稿）启动只读审阅会话，完成后将走查结论归档至测试实测台账。',
    'st-muted-xs',
  ));

  const modeRow = mk('div', null, 'st-graph-controls');
  const modeSel = mk('select', null, 'st-select');
  modeSel.setAttribute('data-testid', 'isolated-blindwalk-mode-select');
  for (const [val, txt] of [
    ['blindwalk', '零先验应用体验盲测 (blindwalk)'],
    ['doc-usability', '公开文档可用性盲测 (doc-usability)'],
  ]) {
    const o = mk('option', txt);
    o.value = val;
    if ((tsState.isolatedMode || 'blindwalk') === val) o.selected = true;
    modeSel.append(o);
  }
  modeSel.addEventListener('change', () => {
    tsState.isolatedMode = modeSel.value;
  });

  const targetInp = mk('input', null, 'st-input');
  targetInp.type = 'text';
  targetInp.setAttribute('data-testid', 'isolated-blindwalk-target-input');
  targetInp.placeholder = '可选：目标本地 URL（如 http://127.0.0.1:4173）';
  targetInp.value = tsState.isolatedTargetUrl || '';
  targetInp.addEventListener('input', () => {
    tsState.isolatedTargetUrl = targetInp.value;
  });

  const launchBtn = testBtn('启动隔离走查会话', 'tests-start-isolated-blindwalk-btn', 'st-btn st-btn-xs', async () => {
    try {
      const res = await apiPost('/api/studio/blindwalk/start-isolated', {
        repo: curRepoId,
        mode: modeSel.value || 'blindwalk',
        targetUrl: String(targetInp.value || '').trim() || null,
      });
      if (!res?.ok) {
        onToast?.(res?.error || '创建隔离走查沙箱失败', { tone: 'warn' });
        return;
      }
      tsState.lastIsolatedRun = res;
      const targetWin = doc?.defaultView || (typeof window !== 'undefined' ? window : globalThis);
      if (typeof targetWin?.dispatchEvent === 'function') {
        const EvCtor = targetWin.CustomEvent || globalThis.CustomEvent;
        if (typeof EvCtor === 'function') {
          targetWin.dispatchEvent(new EvCtor('studio:open-anchor-session', {
            detail: {
              dispatchTier: 'think',
              toolProfile: 'readonly',
              role: 'review',
              addDirs: res.addDirs || [],
              prompt: res.prompt,
              title: `隔离盲测：${res.mode === 'doc-usability' ? '文档可用性' : '零先验体验'}`,
              autoSend: false,
            },
          }));
        }
      }
      onToast?.('已创建物理隔离临时沙箱并预填盲测提示，请在对话区确认发送', { tone: 'emerald' });
      remountTestsIfActive?.();
    } catch (err) {
      onToast?.(err?.message || '启动隔离盲测失败', { tone: 'warn' });
    }
  }, reviewGateBlocked);
  launchBtn.setAttribute('data-dispatch', 'think');
  if (reviewGateBlocked) launchBtn.title = gateTip;

  modeRow.append(modeSel, launchBtn);
  body.append(modeRow, targetInp);

  // 归档本次盲测结论到 artifacts/tests/sft-runs.json
  const recWrap = mk('div', null, 'st-wb-subcard st-focus-stack');
  recWrap.append(mk('strong', '归档走查结论至实测台账 (sft-runs.json)'));
  const recRow = mk('div', null, 'st-graph-controls');
  const verdictSel = mk('select', null, 'st-select');
  verdictSel.setAttribute('data-testid', 'isolated-blindwalk-verdict-select');
  for (const [v, l] of [['PASS', '通过 (PASS)'], ['FAIL', '发现阻断项 (FAIL)']]) {
    const o = mk('option', l);
    o.value = v;
    verdictSel.append(o);
  }
  const openCountInp = mk('input', null, 'st-input');
  openCountInp.type = 'number';
  openCountInp.min = '0';
  openCountInp.value = '0';
  openCountInp.setAttribute('data-testid', 'isolated-blindwalk-open-count');
  openCountInp.placeholder = '未解决阻塞数';

  const summaryInp = mk('input', null, 'st-input');
  summaryInp.type = 'text';
  summaryInp.setAttribute('data-testid', 'isolated-blindwalk-summary-input');
  summaryInp.placeholder = '简要记录本次隔离走查结论与关键观察…';

  const recordBtn = testBtn('写入实测台账', 'tests-record-isolated-blindwalk-btn', 'st-btn st-btn-emerald st-btn-xs', async () => {
    try {
      const res = await apiPost('/api/studio/blindwalk/record-run', {
        repo: curRepoId,
        mode: modeSel.value || 'blindwalk',
        verdict: verdictSel.value,
        openFindingsCount: Number.parseInt(openCountInp.value || '0', 10) || 0,
        summary: String(summaryInp.value || '').trim() || '已完成物理隔离盲测走查',
        hitlConfirmed: true,
      });
      tsState.lastIsolatedArchive = res;
      await onRefreshRepo?.();
      onToast?.(`已将隔离盲测结论（${res.entry?.verdict || verdictSel.value}）归档至 sft-runs.json`, { tone: 'emerald' });
      remountTestsIfActive?.();
    } catch (err) {
      onToast?.(err?.message || '归档隔离盲测结论失败', { tone: 'warn' });
    }
  }, reviewGateBlocked);
  if (reviewGateBlocked) recordBtn.title = gateTip;
  recRow.append(verdictSel, openCountInp, recordBtn);
  recWrap.append(summaryInp, recRow);
  if (tsState.lastIsolatedArchive?.entry) {
    recWrap.append(badge(`最新归档：${tsState.lastIsolatedArchive.entry.verdict} (${tsState.lastIsolatedArchive.entry.mode})`, tsState.lastIsolatedArchive.entry.verdict === 'PASS' ? 'emerald' : 'amber'));
  }
  body.append(recWrap);
  fold.append(body);
  return fold;
}
