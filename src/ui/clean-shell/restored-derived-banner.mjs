// @requirement REQ-STUDIO-043
// @spec SPEC-STUDIO-20261226
// 事务回执与对话流共享的派生文件自动还原提示与阶段②受控刷锁快捷跳转横幅。

import { t, formatList } from '../../i18n.mjs';
import { createDom } from './shared-dom.mjs';

export function normalizeRestoredDerivedFiles(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(p => String(p || '').trim()).filter(Boolean))];
}

export function renderRestoredDerivedFilesBanner(doc, {
  restoredDerivedFiles = [],
  opts = null,
  isAbandoned = false,
  asStandaloneCard = false,
} = {}) {
  const files = normalizeRestoredDerivedFiles(restoredDerivedFiles);
  if (!doc || files.length === 0) return null;
  const { mk, testBtn } = createDom(doc);
  const banner = mk('div', null, asStandaloneCard ? 'st-wb-subcard st-focus-stack st-restored-derived-card' : 'st-notice-banner is-info');
  banner.setAttribute('data-testid', asStandaloneCard ? 'restored-derived-files-card' : 'txn-restored-derived-notice');

  if (asStandaloneCard) {
    banner.append(mk('strong', t('dialogue.restored_derived_files_title')));
  } else {
    banner.append(mk('span', t('dialogue.txn_restored_derived_notice')));
  }
  banner.append(mk('span', t('dialogue.restored_derived_files_hint', { files: formatList(files) })));

  if (!isAbandoned) {
    const jumpBtn = testBtn(
      t('dialogue.restored_derived_lock_jump_btn'),
      'restored-derived-lock-jump-btn',
      'st-btn st-btn-xs',
      () => {
        if (typeof opts?.onOpenTab === 'function') opts.onOpenTab('requirements');
        const openDrawer = typeof opts?.onOpenExecutionDrawer === 'function'
          ? opts.onOpenExecutionDrawer
          : (typeof opts?.openExecDrawer === 'function' ? opts.openExecDrawer : null);
        if (openDrawer) openDrawer({ actionId: 'version_lock_refresh' });
      },
    );
    jumpBtn.setAttribute('data-action-kind', 'auto');
    banner.append(jumpBtn);
  }
  return banner;
}
