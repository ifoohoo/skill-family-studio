// @requirement REQ-STUDIO-045
// @spec SPEC-STUDIO-20261227-2
// 右侧协作栏视口高度几何、折叠偏好与图谱自适应折叠判定辅助。

import { state } from './state-and-dom.mjs';

let railGeometryObserver = null;
let railGeometryFrame = 0;

export function syncCollabRailViewportHeight(rail) {
  if (!rail || rail.hidden || typeof window === 'undefined') return;
  const top = typeof rail.getBoundingClientRect === 'function' ? rail.getBoundingClientRect().top : 0;
  const available = Math.max(180, Math.floor(window.innerHeight - top - 12));
  rail.style.setProperty('--st-collab-rail-available-h', `${available}px`);
}

export function readCollabRailWidth(rail) {
  const width = typeof rail?.getBoundingClientRect === 'function'
    ? Math.round(rail.getBoundingClientRect().width)
    : 0;
  return width || 380;
}

export function scheduleCollabRailViewportHeight(rail) {
  if (typeof requestAnimationFrame !== 'function') { syncCollabRailViewportHeight(rail); return; }
  if (railGeometryFrame) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(railGeometryFrame);
    railGeometryFrame = 0;
  }
  railGeometryFrame = requestAnimationFrame(() => {
    railGeometryFrame = 0;
    syncCollabRailViewportHeight(rail);
  });
}

export function observeCollabRailViewportHeight(rail) {
  if (railGeometryObserver || typeof ResizeObserver !== 'function') return;
  railGeometryObserver = new ResizeObserver(() => scheduleCollabRailViewportHeight(rail));
  for (const node of [document.getElementById('st-main-canvas'), document.getElementById('banner-stack'), document.getElementById('cleanShellHost')]) {
    if (node) railGeometryObserver.observe(node);
  }
  window.addEventListener('resize', () => scheduleCollabRailViewportHeight(rail), { passive: true });
}

export function readCollapsedPref() {
  if (typeof state.collabRailCollapsed === 'boolean') return state.collabRailCollapsed;
  try { state.collabRailCollapsed = typeof localStorage !== 'undefined' && localStorage.getItem('studio.collabRail.collapsed') === '1'; } catch {}
  return Boolean(state.collabRailCollapsed);
}

export const GRAPH_AUTO_COLLAPSE_MAX_VIEWPORT_WIDTH = 1440;

export function isCollabRailAutoCollapseViewport(viewportWidth = null) {
  const explicit = viewportWidth !== null && viewportWidth !== undefined ? Number(viewportWidth) : 0;
  const vw = explicit > 0
    ? explicit
    : (typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 0);
  return vw >= 1024 && vw <= GRAPH_AUTO_COLLAPSE_MAX_VIEWPORT_WIDTH;
}

export function resolveGraphCollabRailAutoCollapse({
  cleanTab = '',
  persistedCollapsed = false,
  manualExpanded = false,
  viewportWidth = null,
  sidebarExpanded = true,
} = {}) {
  if (cleanTab !== 'graph') return false;
  if (persistedCollapsed || manualExpanded || !sidebarExpanded) return false;
  return isCollabRailAutoCollapseViewport(viewportWidth);
}

export function resolveCollabRailAutoCollapse({
  cleanTab = '',
  persistedCollapsed = false,
  manualExpanded = false,
  viewportWidth = null,
  sidebarExpanded = true,
  hasActiveStream = false,
  hasPendingConfirm = false,
} = {}) {
  if (persistedCollapsed || manualExpanded) return false;
  if (cleanTab === 'graph') {
    return resolveGraphCollabRailAutoCollapse({
      cleanTab,
      persistedCollapsed,
      manualExpanded,
      viewportWidth,
      sidebarExpanded,
    });
  }
  if (cleanTab === 'tests') {
    if (hasActiveStream || hasPendingConfirm) return false;
    return true;
  }
  return false;
}

export function isLeftSidebarExpandedForRail() {
  if (typeof document === 'undefined') return true;
  if (document.body?.classList?.contains?.('is-sidebar-collapsed')) return false;
  const sidebar = document.getElementById?.('agentSidebar');
  if (sidebar?.classList?.contains?.('is-collapsed')) return false;
  return true;
}

export function readCollabWidthPref() {
  if (Number.isFinite(state.collabRailWidth) && state.collabRailWidth >= 260 && state.collabRailWidth <= 520) return state.collabRailWidth;
  try {
    const n = typeof localStorage !== 'undefined' ? Number(localStorage.getItem('studio.collabRail.width')) : NaN;
    if (Number.isFinite(n) && n >= 260 && n <= 520) { state.collabRailWidth = Math.round(n); return state.collabRailWidth; }
  } catch {}
  return null;
}
