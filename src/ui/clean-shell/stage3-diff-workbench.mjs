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
  if (items.length === 0) return null;

  const dlg = cleanState?.dialogue || {};
  const section = mk('section', null, 'st-card st-wb-panel-card st-stage3-diff-workbench');
  section.setAttribute('data-testid', 'stage3-diff-workbench');

  const head = mk('div', null, 'st-focus-card-head');
  const titleWrap = mk('div', null, 'st-graph-controls');
  titleWrap.append(
    mk('strong', t('orchestration.stage3_diff_workbench_title'), 'st-primary-title'),
    badge(t('orchestration.stage3_diff_workbench_count', { count: items.length }), 'amber', { withDot: true }),
  );
  head.append(titleWrap, mk('span', t('orchestration.stage3_diff_workbench_hint'), 'st-muted-xs'));
  section.append(head);

  const list = mk('div', null, 'st-wb-section-stack st-stage3-diff-list');
  const effectiveApiPost = apiPost || opts?.apiPost || null;
  const txnCtx = {
    dlg,
    opts: {
      ...opts,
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
    apiJson: apiJson || opts?.apiJson || null,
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
  if (mountedCount === 0) return null;

  // 遵循 design-studio-ui-architecture §2.1(c)：主舞台存在多张待确认卡时，仅保留第一张确认按钮为唯一实心主按钮，其余降级为次按钮
  const primaryButtons = list.querySelectorAll?.('.st-btn-primary') || [];
  for (let i = 1; i < primaryButtons.length; i += 1) {
    primaryButtons[i].classList?.remove?.('st-btn-primary');
  }

  section.append(list);
  return section;
}
