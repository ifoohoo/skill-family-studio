// @requirement REQ-STUDIO-049
// @spec SPEC-STUDIO-20261229-2
// @design design-studio-ui-architecture
// 阶段③主舞台活跃待确认 Diff 审阅工作台（复用统一 Diff 卡片渲染并遵守单屏唯一主按钮焦点让渡）。

import { t } from '../../i18n.mjs';
import { renderTxnDiffCard } from './dialogue-mod-session-topbar.mjs';

export function buildStage3PendingDiffWorkbench(doc, {
  mk,
  badge,
  state,
  cleanState,
  curRepoId,
  pendingConfirmItems = [],
  writable = true,
  isReadOnlyConsumer = false,
  apiJson,
  apiPost,
  onToast,
  opts = {},
  rerender,
} = {}) {
  if (isReadOnlyConsumer) return null;
  const items = Array.isArray(pendingConfirmItems)
    ? pendingConfirmItems.filter(it => it && it.txnId)
    : [];
  const dlg = cleanState?.dialogue || {};
  const versionLockClean = Boolean(
    state?.snap?.versionLock?.present
    && state?.snap?.versionLock?.status === 'fresh'
    && Number(state?.snap?.versionLock?.issueCount || 0) === 0
    && Number(state?.snap?.graphValidation?.errorCount || 0) === 0,
  );
  const pendingTxnIdSet = new Set(items.map(it => String(it.txnId || '')));
  const txnBucket = curRepoId ? dlg.txnsByRepo?.[curRepoId] : null;
  const effectiveApiJson = apiJson || opts?.apiJson || null;
  if (!versionLockClean && curRepoId && !txnBucket && typeof effectiveApiJson === 'function') {
    dlg._txnsLoadingByRepo = dlg._txnsLoadingByRepo || {};
    if (!dlg._txnsLoadingByRepo[curRepoId]) {
      dlg._txnsLoadingByRepo[curRepoId] = true;
      void Promise.resolve(effectiveApiJson(`/api/studio/txns?repo=${encodeURIComponent(curRepoId)}&limit=10`))
        .then(res => {
          dlg.txnsByRepo = dlg.txnsByRepo || {};
          if (res && typeof res === 'object') dlg.txnsByRepo[curRepoId] = res;
        })
        .catch(() => {})
        .finally(() => {
          if (dlg._txnsLoadingByRepo) delete dlg._txnsLoadingByRepo[curRepoId];
          rerender?.();
        });
    }
  }
  const allTxnList = Array.isArray(txnBucket?.transactions)
    ? txnBucket.transactions
    : (Array.isArray(txnBucket?.txns) ? txnBucket.txns : []);
  const warningTxns = versionLockClean
    ? []
    : allTxnList.filter(txn => {
        if (!txn || typeof txn !== 'object') return false;
        const tid = String(txn.txnId || txn.id || '').trim();
        if (!tid || pendingTxnIdSet.has(tid)) return false;
        const st = String(txn.status || '').toLowerCase();
        if (['discarded', 'aborted', 'rolled_back', 'no_changes'].includes(st)) return false;
        return Boolean(String(txn.versionLockRefreshWarning || '').trim());
      });
  if (items.length === 0 && warningTxns.length === 0) return null;
  const section = mk('section', null, 'st-card st-wb-panel-card st-stage3-diff-workbench');
  section.setAttribute('data-testid', 'stage3-diff-workbench');

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    mk('strong', t('orchestration.stage3_diff_workbench_title'), 'st-primary-title'),
    badge(t('orchestration.stage3_diff_workbench_count', { count: items.length + warningTxns.length }), 'amber', { withDot: true }),
  );
  head.append(titleWrap, mk('span', t('orchestration.stage3_diff_workbench_hint'), 'st-muted-xs'));
  section.append(head);

  const list = mk('div', null, 'st-wb-section-stack st-stage3-diff-list');
  const effectiveApiPost = apiPost || opts?.apiPost || null;
  const txnCtx = {
    dlg,
    opts: {
      ...opts,
      snap: opts?.snap || state?.snap || null,
      onTxnSettled: detail => {
        opts?.onTxnSettled?.(detail);
        rerender?.();
      },
      onSessionsChanged: detail => {
        opts?.onSessionsChanged?.(detail);
        rerender?.();
      },
    },
    curRepoId,
    writable,
    apiJson: effectiveApiJson,
    apiPost: effectiveApiPost,
    onToast,
    rerenderDialogue: () => rerender?.(),
  };

  let mountedCount = 0;
  for (const pItem of items) {
    const changes = (Array.isArray(pItem.paths) ? pItem.paths : []).map(p => ({
      path: p,
      kind: 'modified',
      attribution: 'attributed',
    }));
    const card = renderTxnDiffCard(doc, txnCtx, pItem.txnId, changes);
    if (card) {
      list.append(card);
      mountedCount += 1;
    }
  }
  for (const txn of warningTxns) {
    const tid = txn.txnId || txn.id;
    const changes = (Array.isArray(txn.changes) ? txn.changes : []).map(ch => ({
      path: ch?.relPath || ch?.path || '',
      kind: ch?.op === 'added' ? 'created' : (ch?.op === 'deleted' ? 'deleted' : 'modified'),
      attribution: ch?.attribution || 'attributed',
      relPath: ch?.relPath || ch?.path || '',
    })).filter(ch => ch.path);
    if (changes.length === 0) continue;
    const card = renderTxnDiffCard(doc, txnCtx, tid, changes, {
      confirmed: true,
      txnStatus: txn.status,
      versionLockRefreshWarning: txn.versionLockRefreshWarning,
      versionLockValidationErrors: Array.isArray(txn.versionLockValidationErrors) ? txn.versionLockValidationErrors : [],
      versionLockErrorCount: Number(txn.versionLockErrorCount) || 0,
    });
    if (card) {
      list.append(card);
      mountedCount += 1;
    }
  }
  if (mountedCount === 0) return null;

  // 遵循 design-studio-ui-architecture §2.1(c)：主舞台存在多张待确认卡时，仅保留第一张确认按钮为唯一实心主按钮，其余降级为次按钮
  const primaryButtons = list.querySelectorAll?.('.st-btn-primary') || [];
  for (let i = 1; i < primaryButtons.length; i += 1) {
    primaryButtons[i].classList?.remove?.('st-btn-primary');
  }

  section.append(list);
  return section;
}
