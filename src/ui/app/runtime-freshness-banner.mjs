// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// W3.4 应用级常驻升级重启横幅：渲染既有 #st-banner-stack 告警槽位，同事/锁定只读视角物理零 DOM。

import { t } from '../../i18n.mjs';

export const RUNTIME_UPGRADE_BANNER_TESTID = 'runtime-upgrade-restart-banner';

function isReadOnlyConsumerState(state, explicit = false) {
  if (explicit) return true;
  const nav = state?.navState || null;
  return Boolean(
    state?.isReadOnlyConsumer
    || state?.repoAccessRole === 'colleague'
    || nav?.consumerLockMode === 'locked_consumer'
    || nav?.entryRole === 'colleague'
    || nav?.previewRole === 'colleague'
  );
}

function findBannerHost(doc) {
  return doc?.getElementById?.('st-banner-stack') || doc?.querySelector?.('#st-banner-stack') || null;
}

function findExistingBanner(doc, host) {
  return host?.querySelector?.('[data-testid="runtime-upgrade-restart-banner"]')
    || doc?.getElementById?.('st-runtime-upgrade-banner')
    || doc?.querySelector?.('[data-testid="runtime-upgrade-restart-banner"]')
    || null;
}

export function removeRuntimeUpgradeBanner(doc) {
  if (!doc) return;
  const host = findBannerHost(doc);
  findExistingBanner(doc, host)?.remove?.();
}

export function syncRuntimeUpgradeBanner(doc, {
  state = null,
  runtimeFreshness = null,
  isReadOnlyConsumer = false,
  onRequestRestart = null,
} = {}) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const host = findBannerHost(doc);
  const existing = findExistingBanner(doc, host);
  const rf = runtimeFreshness
    || state?.runtimeFreshness
    || state?.env?.runtimeFreshness
    || state?.envState?.runtimeFreshness
    || null;
  const ro = isReadOnlyConsumerState(state, isReadOnlyConsumer);
  if (!host || !rf?.stale || ro) {
    existing?.remove?.();
    return null;
  }
  existing?.remove?.();
  const changedCnt = Number(rf.changedCount || 0);
  const canRestart = Boolean(rf.canRestart);
  const banner = doc.createElement('div');
  banner.id = 'st-runtime-upgrade-banner';
  banner.className = 'st-notice-banner is-warn';
  banner.setAttribute('data-testid', RUNTIME_UPGRADE_BANNER_TESTID);
  banner.setAttribute('role', 'status');
  banner.setAttribute('data-can-restart', canRestart ? '1' : '0');
  const copy = doc.createElement('div');
  copy.className = 'st-runtime-upgrade-banner-copy';
  const title = doc.createElement('strong');
  title.textContent = t('shell.runtime_upgrade_banner_title', { changed_cnt: changedCnt });
  const hint = doc.createElement('span');
  hint.textContent = canRestart
    ? t('shell.runtime_upgrade_banner_restart_hint', { changed_cnt: changedCnt })
    : t('shell.runtime_upgrade_banner_manual_hint', { changed_cnt: changedCnt });
  copy.append(title, hint);
  banner.append(copy);
  if (canRestart) {
    const restartBtn = doc.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'st-btn st-btn-xs st-btn-amber st-runtime-restart-btn';
    restartBtn.setAttribute('data-testid', 'runtime-upgrade-restart-btn');
    restartBtn.textContent = t('shell.restart');
    restartBtn.addEventListener('click', () => {
      if (typeof onRequestRestart === 'function') {
        onRequestRestart();
        return;
      }
      const fallbackBtn = doc.getElementById?.('topbarRuntimeRestartBtn');
      if (fallbackBtn && !fallbackBtn.hidden) fallbackBtn.click?.();
    });
    banner.append(restartBtn);
  }
  host.append(banner);
  return banner;
}
