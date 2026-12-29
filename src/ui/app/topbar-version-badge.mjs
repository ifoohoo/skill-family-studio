// @requirement REQ-STUDIO-049
// @spec SPEC-STUDIO-20261229-2
// @design design-studio-ui-architecture
// 顶栏右侧作者视角轻量运行版本徽标（无描边胶囊、只读消费态与极窄屏隐藏）。

import { t } from '../../i18n.mjs';

export function syncTopbarVersionBadge(doc, { studioVersion = '', isReadOnlyConsumer = false } = {}) {
  if (!doc || typeof doc.getElementById !== 'function') return null;
  const topbar = doc.getElementById('studioTopbar');
  const topbarChildren = Array.isArray(topbar?.children) ? topbar.children : [];
  const topbarRight = topbar?.querySelector?.('.st-topbar-right')
    || doc.querySelector?.('#studioTopbar .st-topbar-right')
    || doc.querySelector?.('.st-topbar-right')
    || topbarChildren.find(ch => String(ch?.className || '').split(/\s+/).includes('st-topbar-right'))
    || null;
  let badge = doc.getElementById('topbarStudioVersionBadge');
  if (isReadOnlyConsumer) {
    if (badge) badge.remove?.();
    return null;
  }
  const cleanVer = String(studioVersion || '').trim();
  if (!cleanVer) {
    if (badge) badge.hidden = true;
    return badge;
  }
  if (!badge && topbarRight && typeof doc.createElement === 'function') {
    badge = doc.createElement('span');
    badge.id = 'topbarStudioVersionBadge';
    badge.className = 'st-topbar-version-badge';
    badge.setAttribute('data-testid', 'topbar-studio-version-badge');
    const overflowWrap = topbarRight.querySelector?.('.st-topbar-overflow-wrap') || null;
    if (overflowWrap && typeof topbarRight.insertBefore === 'function') {
      topbarRight.insertBefore(badge, overflowWrap);
    } else {
      topbarRight.append?.(badge);
    }
  }
  if (!badge) return null;
  const displayVer = cleanVer.startsWith('v') ? cleanVer : `v${cleanVer}`;
  badge.hidden = false;
  badge.textContent = displayVer;
  badge.title = t('shell.topbar_running_version_title', { version: displayVer });
  return badge;
}
