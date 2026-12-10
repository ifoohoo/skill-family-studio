// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-027
// @design design-studio-ui-architecture

import { createDom } from './shared-dom.mjs';
import { ensureCleanShellState } from './state-and-tree.mjs';

export function formatWebUsabilityDecisionBadge(decision) {
  switch (decision) {
    case 'ALLOW':
      return { label: '已放行 (ALLOW)', tone: 'emerald' };
    case 'PASS_WITH_WAIVER':
      return { label: '误报豁免放行 (PASS_WITH_WAIVER)', tone: 'indigo' };
    case 'SKIPPED_NOT_EVALUATED':
      return { label: '未评估放行 (SKIPPED_NOT_EVALUATED)', tone: 'amber' };
    case 'ALLOW_ADVISORY':
      return { label: '仅建议模式 (ADVISORY)', tone: 'zinc' };
    case 'ALLOW_OFF':
      return { label: '门禁已关闭 (OFF)', tone: 'zinc' };
    case 'JOURNEY_MISSING':
      return { label: '待草拟体验路径 (JOURNEY_MISSING)', tone: 'amber' };
    case 'CONFIG_ERROR':
      return { label: '配置错误 (CONFIG_ERROR)', tone: 'rose' };
    case 'NOT_RUN':
      return { label: '尚未运行盲测', tone: 'amber' };
    case 'NOT_APPLICABLE_STAGE':
      return { label: '当前阶段未设卡点', tone: 'zinc' };
    default:
      return { label: `已阻断 (${decision || 'BLOCKED'})`, tone: 'rose' };
  }
}

function invalidateRepoWebUsabilityCache(wuState, curRepoId) {
  const prefix = `${curRepoId || 'default'}::`;
  for (const key of Object.keys(wuState?.statusByKey || {})) {
    if (key.startsWith(prefix)) {
      delete wuState.statusByKey[key];
    }
  }
}

export function ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onLoaded, { force = false } = {}) {
  const cleanState = ensureCleanShellState(state);
  const wuState = cleanState.webUsability;
  const cacheKey = `${curRepoId || 'default'}::${stageId || 'default'}`;
  const cached = wuState.statusByKey[cacheKey] ?? null;
  if (!force && Object.hasOwn(wuState.statusByKey, cacheKey)) {
    return cached;
  }
  if (typeof apiJson !== 'function' || (!force && wuState.loadingByKey[cacheKey])) {
    return cached;
  }
  wuState.loadingByKey[cacheKey] = true;
  const qs = `repo=${encodeURIComponent(curRepoId || '')}${stageId ? `&stage=${encodeURIComponent(stageId)}` : ''}`;
  void apiJson(`/api/studio/web-usability/status?${qs}`)
    .then(res => {
      wuState.statusByKey[cacheKey] = res || { ok: true, enabled: false };
    })
    .catch(() => {
      wuState.statusByKey[cacheKey] = { ok: true, enabled: false };
    })
    .finally(() => {
      wuState.loadingByKey[cacheKey] = false;
      if (typeof onLoaded === 'function') onLoaded();
    });
  return cached;
}

/**
 * 只读 Web 体验盲测面板（条件显隐铁律：无 web-usability.json 即 status.enabled !== true 时返回 null，零 DOM 渲染）。
 */
export function renderWebUsabilityPanel(doc, {
  stageId = 'build_test_and_verify',
  curRepoId = 'default',
  writable = true,
  state,
  apiJson,
  apiPost,
  onToast,
  onRemount,
  onRefreshLifecycle,
} = {}) {
  const wuStatus = ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onRemount);
  // 条件显隐铁律：无 web-usability.json 或未激活时完全不渲染卡片、按钮与门禁行
  if (!wuStatus || wuStatus.enabled !== true) {
    return null;
  }
  // 当无配置错误且项目配置了指定阶段，且当前阶段不在 stages[] 中时，仅在对应阶段渲染
  if (
    wuStatus.errorCode !== 'CONFIG_ERROR'
    && Array.isArray(wuStatus.stages)
    && wuStatus.stages.length > 0
    && stageId
    && !wuStatus.stages.includes(stageId)
  ) {
    return null;
  }

  const { mk, badge, testBtn } = createDom(doc);
  const cleanState = ensureCleanShellState(state);
  const wuState = cleanState.webUsability;
  const cacheKey = `${curRepoId || 'default'}::${stageId || 'default'}`;

  const refreshStatus = () => {
    invalidateRepoWebUsabilityCache(wuState, curRepoId);
    ensureWebUsabilityStatusLoaded(state, curRepoId, stageId, apiJson, onRemount, { force: true });
    onRemount?.();
  };

  const card = mk('section', null, 'st-card st-wb-panel-card st-web-usability-card');
  card.setAttribute('data-testid', 'web-usability-panel');
  card.setAttribute('data-stage-id', stageId);

  const head = mk('div', null, 'st-focus-card-head');
  const headLeft = mk('div', null, 'st-graph-controls');
  const decBadge = formatWebUsabilityDecisionBadge(wuStatus.stageDecision);
  const modeLabel = wuStatus.gateMode === 'required-p0'
    ? '强卡点 (required-p0)'
    : (wuStatus.gateMode === 'off' ? '已关闭 (off)' : '建议模式 (advisory)');
  headLeft.append(
    mk('strong', 'Web 体验盲测（只读）'),
    badge(decBadge.label, decBadge.tone, { withDot: true }),
    badge(modeLabel, wuStatus.gateMode === 'required-p0' ? 'indigo' : 'zinc'),
  );
  const headRight = mk('div', null, 'st-graph-controls');
  headRight.append(testBtn('刷新状态', 'web-usability-refresh-btn', 'st-btn st-btn-xs', refreshStatus));
  head.append(headLeft, headRight);
  card.append(head);

  if (wuStatus.errorCode === 'CONFIG_ERROR' || wuStatus.configError) {
    const errBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    errBox.setAttribute('data-testid', 'web-usability-config-error');
    errBox.append(mk('strong', 'web-usability.json 配置校验失败（CONFIG_ERROR）'));
    errBox.append(mk('div', wuStatus.configError || (wuStatus.reasons || []).join('；'), 'st-muted-xs'));
    card.append(errBox);
    return card;
  }

  if (wuStatus.stageDecision === 'SKIPPED_NOT_EVALUATED' || wuStatus.displayBanner === '未评估放行') {
    const skipBanner = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    skipBanner.setAttribute('data-testid', 'web-usability-skipped-banner');
    skipBanner.append(
      mk('strong', '未评估放行（SKIPPED_NOT_EVALUATED）'),
      mk('div', '当前阶段通过环境受阻跳过登记放行，未完成真实体验盲测；请尽快在可用环境中补跑。', 'st-muted-xs'),
    );
    card.append(skipBanner);
  }

  if (wuStatus.evidenceStale) {
    const staleBanner = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    staleBanner.setAttribute('data-testid', 'web-usability-stale-banner');
    staleBanner.append(
      mk('strong', '证据可能过期'),
      mk('div', '检测到源码、目标声明或冻结体验路径在最近一次盲测后已变更（inputsDigest 不一致），建议重新运行体验盲测。', 'st-muted-xs'),
    );
    card.append(staleBanner);
  }

  // 首次运行前的数据外发合规勾选确认
  const ackRow = mk('label', null, 'st-wb-check-label st-web-usability-ack-row');
  const ackCb = mk('input');
  ackCb.type = 'checkbox';
  ackCb.checked = Boolean(wuState.ackByRepo[curRepoId]);
  ackCb.setAttribute('data-testid', 'web-usability-egress-ack');
  ackCb.addEventListener('change', () => {
    wuState.ackByRepo[curRepoId] = ackCb.checked;
    onRemount?.();
  });
  ackRow.append(
    ackCb,
    mk('span', wuStatus.dataEgressNotice || '截帧图像将发送至当前所选宿主模型服务，请确认 Fixture 已脱敏'),
  );
  card.append(ackRow);

  // V2.2 §3.1 prepareCommand 原样展示与 OS 沙箱风险声明（首次运行或 web-usability.json 摘要变更时须显式确认）
  wuState.prepareCmdAckDigestByRepo ??= {};
  const targetsWithPrepare = (wuStatus.targets || []).filter(t => t?.hasPrepareCommand && t?.prepareCommand);
  if (targetsWithPrepare.length > 0) {
    const prepBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
    prepBox.setAttribute('data-testid', 'web-usability-prepare-command-box');
    prepBox.append(
      mk('strong', '项目预构建命令确认（不对项目预构建脚本提供 OS 沙箱）'),
      mk('div', wuStatus.prepareCommandSandboxNotice || '不对项目预构建脚本提供 OS 沙箱：首次运行或 web-usability.json 摘要变更时，须先核对原样待执行命令并明确确认。', 'st-muted-xs'),
    );
    for (const t of targetsWithPrepare) {
      const pc = t.prepareCommand;
      prepBox.append(mk(
        'pre',
        `${pc.displayCommand}\n(cwd: ${pc.cwd || '.'}, timeoutMs: ${pc.timeoutMs})`,
        'st-code-block',
      ));
    }
    const alreadyServerAcked = !wuStatus.prepareCommandAckRequired;
    const localAcked = Boolean(wuStatus.configSha256 && wuState.prepareCmdAckDigestByRepo[curRepoId] === wuStatus.configSha256);
    if (alreadyServerAcked) {
      prepBox.append(mk('div', `当前配置摘要（${String(wuStatus.configSha256 || '').slice(0, 12)}）的预构建命令已确认；若 web-usability.json 变更将自动重新要求确认。`, 'st-muted-xs'));
    } else {
      const prepAckLbl = mk('label', null, 'st-wb-check-label');
      const prepAckCb = mk('input');
      prepAckCb.type = 'checkbox';
      prepAckCb.checked = localAcked;
      prepAckCb.setAttribute('data-testid', 'web-usability-prepare-cmd-ack');
      prepAckCb.addEventListener('change', () => {
        wuState.prepareCmdAckDigestByRepo[curRepoId] = prepAckCb.checked ? wuStatus.configSha256 : null;
        onRemount?.();
      });
      prepAckLbl.append(
        prepAckCb,
        mk('span', '我已核对上方原样待执行命令，已知晓不对项目预构建脚本提供 OS 沙箱，确认授权运行'),
      );
      prepBox.append(prepAckLbl);
    }
    card.append(prepBox);
  }

  if (wuState.errorByRepo[curRepoId]) {
    card.append(mk('div', wuState.errorByRepo[curRepoId], 'st-wb-inline-error'));
  }

  for (const target of wuStatus.targets || []) {
    for (const scenario of target.scenarios || []) {
      for (const goal of scenario.goals || []) {
        const goalKey = `${curRepoId}::${target.id}::${scenario.id}::${goal.id}`;
        const goalBox = mk('div', null, 'st-wb-subcard st-web-usability-goal-box');
        goalBox.setAttribute('data-testid', `web-usability-goal-${target.id}-${goal.id}`);

        const gHead = mk('div', null, 'st-focus-card-head');
        const gHeadLeft = mk('div', null, 'st-graph-controls');
        const gDec = formatWebUsabilityDecisionBadge(goal.stageDecision);
        gHeadLeft.append(
          mk('strong', `${target.title || target.id} / ${scenario.title || scenario.id}`),
          badge(gDec.label, gDec.tone, { withDot: true }),
        );
        if (goal.evidenceStale) {
          gHeadLeft.append(badge('证据可能过期', 'amber'));
        }
        const isRunning = Boolean(wuState.runningByKey[goalKey]);
        const runBtn = testBtn(
          isRunning ? '正在运行 L-C 盲测…' : '一键运行体验盲测 (L-C)',
          'web-usability-run-btn',
          'st-btn st-btn-xs st-btn-primary',
          async () => {
            if (!wuState.ackByRepo[curRepoId]) {
              const msg = '请先勾选上方数据外发合规确认（「截帧图像将发送至当前所选宿主模型服务，请确认 Fixture 已脱敏」）。';
              wuState.errorByRepo[curRepoId] = msg;
              onToast?.(msg, { tone: 'warn' });
              onRemount?.();
              return;
            }
            if (target.prepareCommandAckRequired && wuState.prepareCmdAckDigestByRepo?.[curRepoId] !== wuStatus.configSha256) {
              const msg = '目标声明了 prepareCommand，请先核对原样命令并勾选「已知晓不对项目预构建脚本提供 OS 沙箱」确认框。';
              wuState.errorByRepo[curRepoId] = msg;
              onToast?.(msg, { tone: 'warn' });
              onRemount?.();
              return;
            }
            if (typeof apiPost !== 'function') return;
            wuState.runningByKey[goalKey] = true;
            wuState.errorByRepo[curRepoId] = null;
            onRemount?.();
            try {
              const runRes = await apiPost('/api/studio/web-usability/run', {
                repo: curRepoId,
                targetId: target.id,
                scenarioId: scenario.id,
                goalId: goal.id,
                stage: stageId,
                ackDataEgress: true,
                ...(target.hasPrepareCommand && wuState.prepareCmdAckDigestByRepo?.[curRepoId] === wuStatus.configSha256
                  ? { ackPrepareCommandDigest: wuStatus.configSha256 }
                  : {}),
              });
              invalidateRepoWebUsabilityCache(wuState, curRepoId);
              if (runRes?.status) {
                wuState.statusByKey[cacheKey] = runRes.status;
              }
              onToast?.(runRes?.message || 'Web 体验盲测已完成', {
                tone: runRes?.blocked ? 'amber' : 'emerald',
              });
              await onRefreshLifecycle?.();
            } catch (err) {
              wuState.errorByRepo[curRepoId] = err?.message || '运行 Web 体验盲测失败';
              onToast?.(wuState.errorByRepo[curRepoId], { tone: 'warn' });
            } finally {
              wuState.runningByKey[goalKey] = false;
              onRemount?.();
            }
          },
          !writable || isRunning || !goal.journeyPresent,
        );
        gHead.append(gHeadLeft, runBtn);
        goalBox.append(gHead);
        goalBox.append(mk('div', `体验任务：${goal.text}`, 'st-muted-xs'));

        if (!goal.journeyPresent) {
          const missBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
          missBox.setAttribute('data-testid', 'web-usability-journey-missing');
          missBox.append(
            mk('strong', '请先草拟体验路径（JOURNEY_MISSING）'),
            mk('div', goal.humanHint || `未找到冻结体验路径 ${goal.journeyPath}，请先运行 blindwalk-run draft-journey 并完成预演确认。`, 'st-muted-xs'),
          );
          goalBox.append(missBox);
          card.append(goalBox);
          continue;
        }

        if (goal.journeyDrifted) {
          const driftBox = mk('div', null, 'st-notice-banner is-warn st-web-usability-banner');
          driftBox.setAttribute('data-testid', 'web-usability-journey-drift');
          driftBox.append(
            mk('strong', '页面结构已漂移（JOURNEY_DRIFT）'),
            mk('div', goal.driftMessage || '原有体验路径中的必需步骤已无法唯一定位，请重新草拟并冻结体验路径。', 'st-muted-xs'),
          );
          goalBox.append(driftBox);
        }

        const lr = goal.latestRun;
        if (lr) {
          const metaLine = [
            `运行事实：${lr.gateOutcome}`,
            `隔离模式：${lr.isolationLevel} / ${lr.fsIsolation}`,
            `跳数：${lr.blindwalkSummary?.completedHops ?? 0}/${lr.blindwalkSummary?.totalHops ?? 0}`,
            `收据摘要：${String(lr.receiptSha256 || '').slice(0, 12)}`,
          ].join(' | ');
          goalBox.append(mk('div', metaLine, 'st-muted-xs st-tabular'));

          // 三栏大白话结论
          const threeCols = mk('div', null, 'st-wb-three-cols st-web-usability-three-cols');
          threeCols.setAttribute('data-testid', 'web-usability-three-columns');
          const colDefs = [
            ['P0', '会卡死/误操作 (P0)', 'rose'],
            ['P1', '会看懵/找半天 (P1)', 'amber'],
            ['P2', '仅界面观感 (P2)', 'zinc'],
          ];
          for (const [sevKey, colTitle, colTone] of colDefs) {
            const colItems = lr.threeColumns?.[sevKey]?.items || [];
            const colEl = mk('div', null, 'st-wb-subcard st-web-usability-col');
            colEl.setAttribute('data-testid', `web-usability-col-${sevKey.toLowerCase()}`);
            const cHead = mk('div', null, 'st-focus-card-head');
            cHead.append(mk('strong', colTitle), badge(`${colItems.length} 项`, colItems.length > 0 ? colTone : 'zinc'));
            colEl.append(cHead);
            if (colItems.length === 0) {
              colEl.append(mk('div', '本轮未检出此类问题。', 'st-muted-xs'));
            } else {
              for (const item of colItems) {
                const itemEl = mk('div', null, 'st-wb-story-item');
                itemEl.append(
                  mk('strong', `[${item.id}] 第 ${item.hop} 跳：${item.symptom}`),
                  mk('div', `证据：${item.evidence}`, 'st-muted-xs'),
                );
                if (item.latestDisposition) {
                  const dLbl = item.latestDisposition.status === 'false-positive-waived'
                    ? '已按误报豁免 (false-positive-waived)'
                    : '已标为修复待重跑 (fixed-pending-rerun，仍阻断直到重跑新收据)';
                  itemEl.append(
                    badge(dLbl, item.latestDisposition.status === 'false-positive-waived' ? 'indigo' : 'amber'),
                    mk('div', `处置理由：${item.latestDisposition.reason}（审批人：${item.latestDisposition.approver}，作者自审：${item.latestDisposition.approverIsAuthor ? '是' : '否'}）`, 'st-muted-xs'),
                  );
                }

                // P0 逐条处置表单
                if (sevKey === 'P0' && writable) {
                  const dKey = `${lr.runId}::${item.id}`;
                  wuState.disposeDraftByKey[dKey] ??= {
                    status: 'fixed-pending-rerun',
                    reason: '',
                    approver: '',
                    approverIsAuthor: false,
                    busy: false,
                  };
                  const draft = wuState.disposeDraftByKey[dKey];
                  const form = mk('div', null, 'st-web-usability-form');
                  form.setAttribute('data-testid', `web-usability-dispose-form-${item.id}`);

                  const stSel = mk('select', null, 'st-select');
                  for (const [val, txt] of [
                    ['fixed-pending-rerun', '已修改待重跑（fixed-pending-rerun，仍阻断）'],
                    ['false-positive-waived', '确认误报豁免（false-positive-waived）'],
                  ]) {
                    const opt = mk('option', txt);
                    opt.value = val;
                    if (draft.status === val) opt.selected = true;
                    stSel.append(opt);
                  }
                  stSel.addEventListener('change', () => { draft.status = stSel.value; });

                  const reasonInp = mk('input', null, 'st-input');
                  reasonInp.type = 'text';
                  reasonInp.placeholder = '填写处置理由（必填）';
                  reasonInp.value = draft.reason;
                  reasonInp.addEventListener('input', () => { draft.reason = reasonInp.value; });

                  const approverInp = mk('input', null, 'st-input');
                  approverInp.type = 'text';
                  approverInp.placeholder = '填写审批人姓名（必填）';
                  approverInp.value = draft.approver;
                  approverInp.addEventListener('input', () => { draft.approver = approverInp.value; });

                  const authorLbl = mk('label', null, 'st-wb-check-label');
                  const authorCb = mk('input');
                  authorCb.type = 'checkbox';
                  authorCb.checked = Boolean(draft.approverIsAuthor);
                  authorCb.addEventListener('change', () => { draft.approverIsAuthor = authorCb.checked; });
                  authorLbl.append(authorCb, mk('span', '审批人是作者本人 (approverIsAuthor)'));

                  const submitDispBtn = testBtn(
                    draft.busy ? '提交中…' : '提交 P0 处置记录',
                    `web-usability-dispose-submit-${item.id}`,
                    'st-btn st-btn-xs',
                    async () => {
                      if (typeof apiPost !== 'function') return;
                      draft.busy = true;
                      onRemount?.();
                      try {
                        const res = await apiPost('/api/studio/web-usability/dispose', {
                          repo: curRepoId,
                          runId: lr.runId,
                          findingId: item.id,
                          status: draft.status,
                          reason: draft.reason,
                          approver: draft.approver,
                          approverIsAuthor: Boolean(draft.approverIsAuthor),
                          stage: stageId,
                        });
                        invalidateRepoWebUsabilityCache(wuState, curRepoId);
                        if (res?.status) wuState.statusByKey[cacheKey] = res.status;
                        onToast?.(`已登记 ${item.id} 处置结果（${res?.stageDecision || '已更新'}）`, { tone: 'emerald' });
                        await onRefreshLifecycle?.();
                      } catch (err) {
                        onToast?.(err?.message || '提交 P0 处置失败', { tone: 'warn' });
                      } finally {
                        draft.busy = false;
                        onRemount?.();
                      }
                    },
                    Boolean(draft.busy),
                  );
                  form.append(stSel, reasonInp, approverInp, authorLbl, submitDispBtn);
                  itemEl.append(form);
                }
                colEl.append(itemEl);
              }
            }
            threeCols.append(colEl);
          }
          goalBox.append(threeCols);

          // 环境受阻跳过表单（仅 ENV_NOT_RUN / ENV_BLOCKED 时显示）
          if (goal.canSkipEnvironment && writable) {
            const sKey = `${lr.runId}::skip`;
            wuState.skipDraftByKey[sKey] ??= {
              reason: '',
              approver: '',
              approverIsAuthor: false,
              busy: false,
            };
            const sDraft = wuState.skipDraftByKey[sKey];
            const skipForm = mk('div', null, 'st-web-usability-form st-web-usability-skip-form');
            skipForm.setAttribute('data-testid', 'web-usability-skip-form');
            skipForm.append(
              mk('strong', `环境受阻跳过登记（当前运行状态：${lr.gateOutcome}）`),
              mk('div', '仅在环境受阻（ENV_NOT_RUN / ENV_BLOCKED）下允许登记跳过，放行后将醒目标记为「未评估放行」。', 'st-muted-xs'),
            );
            const sReason = mk('input', null, 'st-input');
            sReason.type = 'text';
            sReason.placeholder = '填写环境受阻跳过理由（必填）';
            sReason.value = sDraft.reason;
            sReason.addEventListener('input', () => { sDraft.reason = sReason.value; });

            const sApprover = mk('input', null, 'st-input');
            sApprover.type = 'text';
            sApprover.placeholder = '填写审批人姓名（必填）';
            sApprover.value = sDraft.approver;
            sApprover.addEventListener('input', () => { sDraft.approver = sApprover.value; });

            const sAuthorLbl = mk('label', null, 'st-wb-check-label');
            const sAuthorCb = mk('input');
            sAuthorCb.type = 'checkbox';
            sAuthorCb.checked = Boolean(sDraft.approverIsAuthor);
            sAuthorCb.addEventListener('change', () => { sDraft.approverIsAuthor = sAuthorCb.checked; });
            sAuthorLbl.append(sAuthorCb, mk('span', '审批人是作者本人 (approverIsAuthor)'));

            const submitSkipBtn = testBtn(
              sDraft.busy ? '登记中…' : '登记环境受阻跳过（未评估放行）',
              'web-usability-skip-submit-btn',
              'st-btn st-btn-xs',
              async () => {
                if (typeof apiPost !== 'function') return;
                sDraft.busy = true;
                onRemount?.();
                try {
                  const res = await apiPost('/api/studio/web-usability/skip', {
                    repo: curRepoId,
                    runId: lr.runId,
                    reason: sDraft.reason,
                    approver: sDraft.approver,
                    approverIsAuthor: Boolean(sDraft.approverIsAuthor),
                    stage: stageId,
                  });
                  invalidateRepoWebUsabilityCache(wuState, curRepoId);
                  if (res?.status) wuState.statusByKey[cacheKey] = res.status;
                  onToast?.('已登记环境受阻跳过（未评估放行）', { tone: 'amber' });
                  await onRefreshLifecycle?.();
                } catch (err) {
                  onToast?.(err?.message || '登记环境跳过失败', { tone: 'warn' });
                } finally {
                  sDraft.busy = false;
                  onRemount?.();
                }
              },
              Boolean(sDraft.busy),
            );
            skipForm.append(sReason, sApprover, sAuthorLbl, submitSkipBtn);
            goalBox.append(skipForm);
          }
        } else {
          goalBox.append(mk('div', goal.humanHint || '尚无盲测收据，请勾选数据外发确认后运行体验盲测。', 'st-muted-xs'));
        }

        card.append(goalBox);
      }
    }
  }

  return card;
}
