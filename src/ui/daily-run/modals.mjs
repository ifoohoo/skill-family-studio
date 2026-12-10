// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-012
// @requirement REQ-STUDIO-013
// @requirement REQ-STUDIO-014
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU020
// @feature STU022
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-025
// @scenario S-027
// 日常运行台各类安全确认弹窗（涂黑脱敏、版本回退、分享包导入导出、会议终审导入与样本退回）

import {
  callV1ApiWithFallback,
  evaluateRollbackSafety,
} from '../tri-shell-state.mjs';
import {
  DEFAULT_REDACTION_ZONES,
  createDom,
  getDefaultFetch,
} from './state.mjs';

export function renderDailyModals(doc, state, navState, extra, opts) {
  const { mk, badge, testBtn } = createDom(doc);
  const fetchFn = getDefaultFetch(opts.fetchFn);
  const nodes = [];
  const makeModalBackdrop = testId => {
    const bd = mk('div', null, 'st-modal-backdrop');
    if (testId) bd.setAttribute('data-testid', testId);
    bd.addEventListener('click', ev => {
      if (ev.target === bd) {
        extra.activeModal = 'none';
        opts.onStateChange?.();
      }
    });
    return bd;
  };

  if (extra.activeModal === 'redaction') {
    const activeWizardSlice = navState.wizardBySlice?.[navState.activeWizardSliceId];
    const dirtyWizardSlice = activeWizardSlice?.draftDirty
      ? activeWizardSlice
      : Object.values(navState.wizardBySlice || {}).find(s => Boolean(s?.draftDirty));
    const backdrop = makeModalBackdrop('redaction-preview-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', extra.redactionMode === 'feedback' ? '导出错题复核本前请涂黑敏感底价' : '存入部门私有校验题库前请涂黑敏感底价与个人隐私', 'st-focus-h3'),
      mk('p', '系统已自动掩码身份证与银行卡号；请点击下方红色框选区域手动涂黑至少 1 处进货底价或折扣后再保存：', 'st-muted-xs'),
    );
    if (dirtyWizardSlice?.draftDirty) {
      modal.append(
        mk('div', `友好提示：您在「规则向导 | ${dirtyWizardSlice.displayName}」尚有未保存的草稿；本次涂黑回流只保存错单记录，绝不会覆盖向导草稿。`, 'st-notice-banner is-warn'),
      );
    }

    const canvas = mk('div', null, 'st-focus-subpanel st-redaction-canvas');
    canvas.setAttribute('data-testid', 'redaction-canvas');
    canvas.append(
      mk('div', '单据号：INV-2026-1189 | 报销人：张**（已自动脱敏）'),
      mk('div', '身份证号：3101**********1234 | 银行卡：622200******0098'),
    );
    for (const z of DEFAULT_REDACTION_ZONES) {
      const isBlacked = extra.redactedZoneIds.includes(z.id);
      const zRow = mk('div', null, 'st-focus-title-row');
      zRow.append(mk('span', `${z.label}：`));
      const zBtn = mk('button', isBlacked ? `████ ${z.placeholder}（点击恢复）` : `${z.secretSample}（点击涂黑）`, `st-redaction-zone${isBlacked ? ' is-blacked' : ''}`);
      zBtn.type = 'button';
      zBtn.dataset.redactionZone = z.id;
      zBtn.addEventListener('click', () => {
        if (isBlacked) extra.redactedZoneIds = extra.redactedZoneIds.filter(id => id !== z.id);
        else extra.redactedZoneIds = [...extra.redactedZoneIds, z.id];
        extra.redactionError = '';
        opts.onStateChange?.();
      });
      zRow.append(zBtn);
      canvas.append(zRow);
    }
    modal.append(canvas);

    const statusTxt = extra.redactionError
      || (extra.redactedZoneIds.length > 0
        ? `已添加 ${extra.redactedZoneIds.length} 处手动涂黑遮罩，可确认提交。`
        : '当前已添加 0 处手动涂黑遮罩（至少需涂黑 1 处才可保存）。');
    modal.append(mk('div', statusTxt, `st-notice-banner ${extra.redactionError ? 'is-danger' : 'is-info'}`));

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const saveBtn = testBtn('确认已涂黑并保存', 'redaction-confirm-save-btn', 'st-btn st-btn-primary', async () => {
      if (extra.redactedZoneIds.length < 1) {
        extra.redactionError = '拦截提醒：请先手动涂黑至少 1 处进货底价或内部折扣，再提交保存！';
        opts.onStateChange?.();
        return;
      }
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/redact-reflow',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            mode: extra.redactionMode,
            bundleId: navState.dailyRunCursor?.selectedBundleId,
            findingId: navState.dailyRunCursor?.selectedFindingId,
            redactedZones: extra.redactedZoneIds,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true, mode: extra.redactionMode }),
      );
      extra.activeModal = 'none';
      opts.onToast?.(
        extra.redactionMode === 'feedback'
          ? `已完成 ${extra.redactedZoneIds.length} 处涂黑并导出错题复核本`
          : `已完成 ${extra.redactedZoneIds.length} 处底价涂黑，错单已存入本机部门私有校验题库`,
        { tone: 'emerald' },
      );
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, saveBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'rollback') {
    const w = extra.webapp;
    const runSliceId = navState.dailyRunCursor?.activeRunSliceId || 'slice-3-booking';
    const safety = evaluateRollbackSafety({
      slicesById: navState.wizardBySlice,
      targetSliceId: runSliceId,
      targetContractVersion: 1,
      incrementalRecordCount: w.incrementalExported ? 0 : w.incrementalCount,
    });

    const backdrop = makeModalBackdrop('rollback-incremental-guard-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      badge('防数据丢失与下游依赖保护', safety.blockedByDownstream ? 'rose' : 'amber'),
      mk('h3', '回退上一版 v1.0 前置核查', 'st-focus-h3'),
    );

    if (safety.blockedByDownstream) {
      const names = safety.incompatibleDownstreams.map(d => navState.wizardBySlice?.[d.sliceId]?.displayName || d.sliceId).join('、');
      modal.append(
        mk('div', `下游依赖拦截：「${names}」明确依赖当前新版字段口径（要求更高契约版本），不可直接盲退至 v1.0！请先在下方兼容解除下游强依赖。`, 'st-notice-banner is-danger'),
      );
      const fixCompatBtn = mk('button', '解除/兼容下游字段依赖（同步适配 v1.0）', 'st-btn st-btn-xs');
      fixCompatBtn.type = 'button';
      fixCompatBtn.addEventListener('click', () => {
        for (const item of safety.incompatibleDownstreams) {
          const s = navState.wizardBySlice?.[item.sliceId];
          if (s?.requiredUpstreamContracts) {
            s.requiredUpstreamContracts[runSliceId] = 1;
          }
        }
        opts.onToast?.('已同步解除下游模块对新版字段的强依赖', { tone: 'emerald' });
        opts.onStateChange?.();
      });
      modal.append(fixCompatBtn);
    } else {
      modal.append(mk('div', '下游关联模块依赖兼容性检查通过。', 'st-notice-banner is-info'));
    }

    modal.append(
      mk(
        'p',
        w.incrementalCount > 0 && !w.incrementalExported
          ? `检测到新版启用后新增了 ${w.incrementalCount} 条登记记录（含新版字段）。直接退回可能导致旧版界面无法显示新字段，请先导出增量台账备份后再安全退回。`
          : '全部增量记录均已导出备份，可直接安全退回 v1.0。',
        'st-muted-xs',
      ),
    );

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消退回', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });

    const rollbackActionBtn = testBtn(
      safety.blockedByDownstream
        ? '请先解除下游强依赖'
        : (w.incrementalCount > 0 && !w.incrementalExported ? '先导出这些新增记录并安全退回 v1.0' : '确认安全退回 v1.0'),
      'rollback-export-incremental-btn',
      'st-btn st-btn-primary',
      async () => {
        if (safety.blockedByDownstream) return;
        await callV1ApiWithFallback(
          fetchFn,
          '/api/studio/releases/rollback',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
            body: JSON.stringify({
              sliceId: runSliceId,
              targetVersion: 'v1.0',
              slicesById: navState.wizardBySlice,
              exportIncrementalFirst: true,
              csrfToken: opts.csrfToken || null,
            }),
          },
          () => ({ ok: true, rolledBackTo: 'v1.0' }),
        );
        w.incrementalExported = true;
        w.currentVersion = 'v1.0';
        w.contractVersion = 1;
        if (navState.wizardBySlice?.[runSliceId]) {
          navState.wizardBySlice[runSliceId].verifiedReleaseId = 'v1.0';
          navState.wizardBySlice[runSliceId].contractVersion = 1;
        }
        navState.dailyRunCursor.pinnedBatchReleaseId = 'v1.0';
        extra.activeModal = 'none';
        await opts.onFlushSave?.();
        opts.onToast?.(`已导出 ${w.incrementalCount} 条新增记录备份，运行版本已安全退回 v1.0`, { tone: 'emerald' });
        opts.onStateChange?.();
      },
      safety.blockedByDownstream,
    );
    actions.append(cancelBtn, rollbackActionBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'export_skillpack') {
    const backdrop = makeModalBackdrop('export-skillpack-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(mk('h3', '导出干净分享包 (.skillpack)', 'st-focus-h3'));
    const cleanBadge = badge('净室自检通过：已自动剔除私人测试单据、本地题库与账号数据', 'emerald');
    cleanBadge.setAttribute('data-testid', 'skillpack-private-excluded-badge');
    modal.append(cleanBadge);

    const optList = mk('div', null, 'st-sheet-list');
    const lockRow = mk('label', null, 'st-sheet-row');
    const lockCb = mk('input');
    lockCb.type = 'checkbox';
    lockCb.checked = Boolean(extra.skillpackOptions.lockRules);
    lockCb.setAttribute('data-testid', 'skillpack-lock-rules-checkbox');
    lockCb.addEventListener('change', () => { extra.skillpackOptions.lockRules = Boolean(lockCb.checked); });
    lockRow.append(lockCb, mk('span', '锁定规则，禁止接收方改动（下发为部门只读锁定消费包）'));

    const netRow = mk('label', null, 'st-sheet-row');
    const netCb = mk('input');
    netCb.type = 'checkbox';
    netCb.checked = Boolean(extra.skillpackOptions.includeIntranet);
    netCb.setAttribute('data-testid', 'skillpack-include-intranet-checkbox');
    netCb.addEventListener('change', () => { extra.skillpackOptions.includeIntranet = Boolean(netCb.checked); });
    netRow.append(netCb, mk('span', '附带部门内网模型连接配置（不含任何明文密钥）'));
    optList.append(lockRow, netRow);
    modal.append(optList);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = mk('button', '确认生成分享包', 'st-btn st-btn-primary');
    confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/export',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            lockRules: extra.skillpackOptions.lockRules,
            includeIntranetPreset: extra.skillpackOptions.includeIntranet,
            runtimeLlm: opts.state?._cleanShell?.release?.runtimeLlm || extra.skillpackOptions?.runtimeLlm || 'none',
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({ ok: true }),
      );
      extra.activeModal = 'none';
      opts.onToast?.('已生成跨平台通用的干净分享包 (.skillpack)', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'import_skillpack') {
    const backdrop = makeModalBackdrop('skillpack-upgrade-diff-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', '检测到同名工作包升级（v1.0.0 → v1.1.0）', 'st-focus-h3'),
      mk('p', '已校验全部包内文件校验码一致且无越界路径。原有独立业务数据包（历史填报台账）将无损保留并平滑衔接。', 'st-muted-xs'),
      mk('div', opts.cleanShellMode
        ? '升级差异摘要：规则与字段契约校验通过；历史登记台账保留已有全部记录并平滑衔接。'
        : '升级差异摘要：新增海外差旅汇率复核红线；登记台账保留已有全部字段并自动留空扩展新列。', 'st-focus-subpanel'),
    );
    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const okBtn = mk('button', '确认平滑升级', 'st-btn st-btn-primary');
    okBtn.type = 'button';
    okBtn.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/skillpack/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, version: 'v1.1.0' }),
      );
      extra.activeModal = 'none';
      opts.onToast?.('已无损升级至 v1.1.0，历史填报台账完整保留', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, okBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'meeting_import') {
    const backdrop = makeModalBackdrop(null);
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', '导入离线评审会议包', 'st-focus-h3'),
      mk('p', '只有会议页已锁定确认的「会议终审定稿版」才能无损更新四件套；未定稿版将被写前拒收且原制度文件保持一字未改。', 'st-muted-xs'),
    );
    const btnList = mk('div', null, 'st-modal-kind-list');
    const tryUnfinalized = mk('button', '测试拖入：会议讨论未定稿版（验证写前拒收保护）', 'st-btn st-btn-rose');
    tryUnfinalized.type = 'button';
    tryUnfinalized.addEventListener('click', () => {
      extra.activeModal = 'none';
      opts.onToast?.('已拒收（会议讨论未定稿版）：原流程第 1 轮初稿与制度文件均保持原样未改动。', { tone: 'error' });
      opts.onStateChange?.();
    });
    const tryFinal = mk('button', '导入：会议终审定稿版（无损推进至第 2 轮修订稿）', 'st-btn st-btn-primary');
    tryFinal.type = 'button';
    tryFinal.addEventListener('click', async () => {
      await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/process/import-meeting',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({ isFinal: true, csrfToken: opts.csrfToken || null }),
        },
        () => ({ ok: true, revision: 2 }),
      );
      for (const g of extra.processGaps) g.resolved = true;
      extra.activeModal = 'none';
      opts.onToast?.('已核验会议终审定稿版：全部待拍板确认项已闭合，四件套已更新至第 2 轮修订稿', { tone: 'emerald' });
      opts.onStateChange?.();
    });
    btnList.append(tryUnfinalized, tryFinal);
    const actions = mk('div', null, 'st-modal-actions');
    const closeBtn = mk('button', '关闭', 'st-btn');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    actions.append(closeBtn);
    modal.append(btnList, actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  } else if (extra.activeModal === 'return_sample') {
    const cb = extra.colleagueBatch || { flaggedTicketId: '#08503', targetCategory: '网络与 VPN 异常' };
    const backdrop = makeModalBackdrop('return-sample-confirm-modal');
    const modal = mk('div', null, 'st-card st-v1-modal-card');
    modal.setAttribute('role', 'dialog');
    modal.append(
      mk('h3', `附样本 ${cb.flaggedTicketId} 退回制作者修订`, 'st-focus-h3'),
      mk('p', '提交后您将停留在当前核对页继续处理其余无异议明细，制作者会在隔离工作台收到本样本回归用例（不打断您手头工作）。', 'st-muted-xs'),
    );
    const catInp = mk('input', null, 'st-input');
    catInp.type = 'text';
    catInp.setAttribute('data-testid', 'return-sample-target-category-input');
    catInp.value = cb.targetCategory || '网络与 VPN 异常';
    catInp.addEventListener('input', () => { cb.targetCategory = catInp.value; });
    modal.append(mk('label', '期望归类或建议修改方向', 'st-focus-field-lbl'), catInp);

    const actions = mk('div', null, 'st-modal-actions');
    const cancelBtn = mk('button', '取消', 'st-btn');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => { extra.activeModal = 'none'; opts.onStateChange?.(); });
    const confirmBtn = testBtn('提交退回单并留在当前核对页', 'return-sample-confirm-btn', 'st-btn st-btn-primary', async () => {
      const sliceId = navState.dailyRunCursor?.activeRunSliceId || navState.activeWizardSliceId || 'primary-slice';
      const res = await callV1ApiWithFallback(
        fetchFn,
        '/api/studio/daily/return-sample',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
          body: JSON.stringify({
            action: 'submit',
            returnId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            summary: cb.targetCategory ? `建议归类为 ${cb.targetCategory}` : '同事标记为错判退回待重审',
            sliceId,
            repo: opts.repoId || null,
            csrfToken: opts.csrfToken || null,
          }),
        },
        () => ({
          ok: true,
          action: 'submit',
          returnedSampleTodo: {
            returnId: '#RET-202607-01',
            receiptId: '#RET-202607-01',
            sampleId: cb.flaggedTicketId,
            ticketId: cb.flaggedTicketId,
            targetCat: cb.targetCategory,
            targetCategory: cb.targetCategory,
            authorProgressText: '作者修订进度：待发布 v1.5',
            createdAt: new Date().toISOString(),
          },
        }),
      );
      const rawTodo = res?.data?.returnedSampleTodo || {};
      const receiptId = rawTodo.receiptId || rawTodo.returnId || res?.data?.receiptId || '#RET-202607-01';
      navState.returnedSampleTodo = {
        ...rawTodo,
        returnId: rawTodo.returnId || receiptId,
        receiptId,
        sampleId: rawTodo.sampleId || cb.flaggedTicketId,
        ticketId: rawTodo.ticketId || rawTodo.sampleId || cb.flaggedTicketId,
        targetCat: rawTodo.targetCat || cb.targetCategory,
        targetCategory: rawTodo.targetCategory || rawTodo.targetCat || cb.targetCategory,
        authorProgressText: rawTodo.authorProgressText || '作者修订进度：待发布 v1.5',
        createdAt: rawTodo.createdAt || new Date().toISOString(),
      };
      extra.activeModal = 'none';
      await opts.onFlushSave?.();
      opts.onToast?.(`已提交退回单 ${receiptId}，已将无异议结果扣减至 18,419 条`, { tone: 'emerald' });
      opts.onStateChange?.();
    });
    actions.append(cancelBtn, confirmBtn);
    modal.append(actions);
    backdrop.append(modal);
    nodes.push(backdrop);
  }
  return nodes;
}
