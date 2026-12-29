// @requirement REQ-STUDIO-048
// @spec SPEC-STUDIO-20261229-1
// 阶段③主操作区显式「刷新追溯锁」次级按钮（从 orchestration-module.mjs 独立拆出以严守 800 行上限）。

import { t } from '../../i18n.mjs';

export function appendStage3RefreshVersionLockButton(container, {
  testBtn,
  state,
  snap,
  writable = true,
  isReadOnlyConsumer = false,
  onOpenExecutionDrawer = null,
}) {
  if (!container || typeof testBtn !== 'function') return null;
  const isLocked = Boolean(
    isReadOnlyConsumer
    || state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (isLocked || snap?.configStatus === 'unconfigured' || typeof onOpenExecutionDrawer !== 'function') {
    return null;
  }
  const btn = testBtn(
    t('orchestration.refresh_version_lock_btn'),
    'stage3-refresh-version-lock-btn',
    'st-btn st-btn-xs',
    () => {
      if (!writable) return;
      onOpenExecutionDrawer({ actionId: 'version_lock_refresh' });
    },
    !writable,
  );
  btn.title = t('orchestration.refresh_version_lock_tip');
  container.append(btn);
  return btn;
}
