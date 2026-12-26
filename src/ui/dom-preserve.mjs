// @requirement REQ-STUDIO-015
// @feature STU012
// @feature STU018

/**
 * 在容器执行局部/整块 DOM 重绘前捕获滚动位置、<details> 展开态与聚焦输入光标准确位置，
 * 重绘完成后安全恢复（包含对 Node 单测桩 DOM 的零报错兼容）。
 */

const SCROLL_SELECTOR = [
  '[data-preserve-scroll]',
  '.acp-stream',
  '.st-review-sidebar',
  '.st-reader-dock',
  '.st-lc-matrix-scroll',
  '.clean-tree-scroll',
  '.clean-preview-scroll',
  '.clean-tests-console-body',
  '.st-table-wrap',
].join(', ');

function getDetailsKey(det, idx) {
  if (!det) return `idx:${idx}`;
  if (det.id) return `id:${det.id}`;
  const pk = det.getAttribute?.('data-preserve-key') || det.dataset?.preserveKey;
  if (pk) return `pk:${pk}`;
  const tid = det.getAttribute?.('data-testid') || det.dataset?.testid;
  if (tid) return `tid:${tid}`;
  const sum = det.querySelector?.('summary');
  const sumTxt = String(sum?.textContent || '').trim().slice(0, 48);
  return `idx:${idx}:${sumTxt}`;
}

function getScrollKey(node, idx) {
  if (!node) return `sc:${idx}`;
  const pk = node.getAttribute?.('data-preserve-scroll') || node.dataset?.preserveScroll;
  if (pk) return `pk:${pk}`;
  if (node.id) return `id:${node.id}`;
  const tid = node.getAttribute?.('data-testid') || node.dataset?.testid;
  if (tid) return `tid:${tid}`;
  return `cls:${node.className || ''}:${idx}`;
}

function isNodeInside(root, candidate) {
  if (!root || !candidate) return false;
  if (root === candidate) return true;
  if (typeof root.contains === 'function') {
    try {
      return Boolean(root.contains(candidate));
    } catch {}
  }
  let cur = candidate;
  let guard = 0;
  while (cur && guard < 100) {
    if (cur === root) return true;
    cur = cur.parentNode || null;
    guard += 1;
  }
  return false;
}

function captureFocusDescriptor(containerEl, doc) {
  const active = doc?.activeElement || null;
  if (!active || !isNodeInside(containerEl, active)) return null;
  const tag = String(active.tagName || '').toLowerCase();
  if (!['input', 'textarea', 'select', 'button'].includes(tag) && !active.isContentEditable) {
    return null;
  }
  const desc = {
    tagName: tag,
    id: active.id || '',
    testid: active.getAttribute?.('data-testid') || active.dataset?.testid || '',
    preserveFocus: active.getAttribute?.('data-preserve-focus') || active.dataset?.preserveFocus || '',
    name: active.name || '',
    type: active.type || '',
    selectionStart: null,
    selectionEnd: null,
    selectionDirection: 'none',
  };
  try {
    if (typeof active.selectionStart === 'number') {
      desc.selectionStart = active.selectionStart;
      desc.selectionEnd = typeof active.selectionEnd === 'number' ? active.selectionEnd : active.selectionStart;
      desc.selectionDirection = active.selectionDirection || 'none';
    }
  } catch {}
  return desc;
}

function findRestoredFocusTarget(containerEl, desc, doc) {
  if (!desc || !containerEl) return null;
  const qs = sel => (typeof containerEl.querySelector === 'function' ? containerEl.querySelector(sel) : null);
  if (desc.preserveFocus) {
    const byPk = qs(`[data-preserve-focus="${desc.preserveFocus}"]`);
    if (byPk) return byPk;
  }
  if (desc.id) {
    const byId = doc?.getElementById?.(desc.id) || qs(`#${desc.id}`);
    if (byId && isNodeInside(containerEl, byId)) return byId;
  }
  if (desc.testid) {
    const byTid = qs(`[data-testid="${desc.testid}"]`);
    if (byTid) return byTid;
  }
  if (desc.name && desc.tagName) {
    const byName = qs(`${desc.tagName}[name="${desc.name}"]`);
    if (byName) return byName;
  }
  return null;
}

/**
 * 捕获容器当前滚动位、`<details>` 展开态与聚焦元素光标。
 * @param {HTMLElement|object|null} containerEl
 * @param {object} [opts]
 */
export function capturePreservationSnapshot(containerEl, opts = {}) {
  const doc = opts.doc || containerEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const mainCanvas = opts.mainCanvas || doc?.getElementById?.('st-main-canvas') || null;
  if (!containerEl) {
    return {
      containerScrollTop: 0,
      containerScrollLeft: 0,
      mainScrollTop: Number(mainCanvas?.scrollTop) || 0,
      mainScrollLeft: Number(mainCanvas?.scrollLeft) || 0,
      descendantScrolls: [],
      detailsOpenMap: new Map(),
      focusDesc: null,
      hasMainCanvas: Boolean(mainCanvas),
    };
  }

  const descendantScrolls = [];
  if (typeof containerEl.querySelectorAll === 'function') {
    try {
      const nodes = Array.from(containerEl.querySelectorAll(SCROLL_SELECTOR));
      nodes.forEach((node, idx) => {
        const top = Number(node.scrollTop) || 0;
        const left = Number(node.scrollLeft) || 0;
        if (top > 0 || left > 0) {
          descendantScrolls.push({ key: getScrollKey(node, idx), top, left });
        }
      });
    } catch {}
  }

  const detailsOpenMap = new Map();
  if (typeof containerEl.querySelectorAll === 'function') {
    try {
      const details = Array.from(containerEl.querySelectorAll('details'));
      details.forEach((det, idx) => {
        detailsOpenMap.set(getDetailsKey(det, idx), Boolean(det.open));
      });
    } catch {}
  }

  return {
    containerScrollTop: Number(containerEl.scrollTop) || 0,
    containerScrollLeft: Number(containerEl.scrollLeft) || 0,
    mainScrollTop: mainCanvas && mainCanvas !== containerEl ? (Number(mainCanvas.scrollTop) || 0) : 0,
    mainScrollLeft: mainCanvas && mainCanvas !== containerEl ? (Number(mainCanvas.scrollLeft) || 0) : 0,
    hasMainCanvas: Boolean(mainCanvas && mainCanvas !== containerEl),
    descendantScrolls,
    detailsOpenMap,
    focusDesc: captureFocusDescriptor(containerEl, doc),
  };
}

/**
 * 恢复先前捕获的滚动位、`<details>` 展开态与聚焦输入光标。
 * @param {HTMLElement|object|null} containerEl
 * @param {object|null} snap
 * @param {object} [opts]
 */
export function restorePreservationSnapshot(containerEl, snap, opts = {}) {
  if (!containerEl || !snap) return;
  const doc = opts.doc || containerEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const mainCanvas = opts.mainCanvas || doc?.getElementById?.('st-main-canvas') || null;

  if (snap.detailsOpenMap?.size > 0 && typeof containerEl.querySelectorAll === 'function') {
    try {
      const details = Array.from(containerEl.querySelectorAll('details'));
      details.forEach((det, idx) => {
        const key = getDetailsKey(det, idx);
        if (snap.detailsOpenMap.has(key)) {
          const nextOpen = Boolean(snap.detailsOpenMap.get(key));
          if (Boolean(det.open) !== nextOpen) {
            det.open = nextOpen;
          }
        }
      });
    } catch {}
  }

  if (snap.focusDesc) {
    const target = findRestoredFocusTarget(containerEl, snap.focusDesc, doc);
    if (target && typeof target.focus === 'function') {
      try {
        if (doc?.activeElement !== target) {
          try {
            target.focus({ preventScroll: true });
          } catch {
            target.focus();
          }
        }
        if (
          typeof snap.focusDesc.selectionStart === 'number'
          && typeof target.setSelectionRange === 'function'
        ) {
          const valLen = String(target.value ?? '').length;
          const start = Math.min(valLen, Math.max(0, snap.focusDesc.selectionStart));
          const end = Math.min(valLen, Math.max(start, snap.focusDesc.selectionEnd ?? start));
          target.setSelectionRange(start, end, snap.focusDesc.selectionDirection || 'none');
        }
      } catch {}
    }
  }

  const applyScrollPositions = () => {
    try {
      if (snap.containerScrollTop > 0 || snap.containerScrollLeft > 0) {
        if (typeof containerEl.scrollTop === 'number') containerEl.scrollTop = snap.containerScrollTop;
        if (typeof containerEl.scrollLeft === 'number') containerEl.scrollLeft = snap.containerScrollLeft;
      }
      if (snap.hasMainCanvas && mainCanvas && mainCanvas !== containerEl && (snap.mainScrollTop > 0 || snap.mainScrollLeft > 0)) {
        if (typeof mainCanvas.scrollTop === 'number') mainCanvas.scrollTop = snap.mainScrollTop;
        if (typeof mainCanvas.scrollLeft === 'number') mainCanvas.scrollLeft = snap.mainScrollLeft;
      }
      if (snap.descendantScrolls?.length > 0 && typeof containerEl.querySelectorAll === 'function') {
        const byKey = new Map();
        const nodes = Array.from(containerEl.querySelectorAll(SCROLL_SELECTOR));
        nodes.forEach((node, idx) => {
          byKey.set(getScrollKey(node, idx), node);
        });
        for (const item of snap.descendantScrolls) {
          const node = byKey.get(item.key);
          if (node) {
            if (typeof node.scrollTop === 'number') node.scrollTop = item.top;
            if (typeof node.scrollLeft === 'number') node.scrollLeft = item.left;
          }
        }
      }
    } catch {}
  };

  applyScrollPositions();
  if (
    typeof requestAnimationFrame === 'function'
    && (snap.containerScrollTop > 0 || snap.mainScrollTop > 0 || (snap.descendantScrolls?.length ?? 0) > 0)
  ) {
    requestAnimationFrame(applyScrollPositions);
  }
}

/**
 * 同步执行 DOM 变更，同时自动保存并恢复容器及祖先画布滚动位置、`<details>` 展开态和输入框焦点光标。
 * @param {HTMLElement|object|null} containerEl
 * @param {Function} mutateDomFn
 * @param {object} [opts]
 */
export function preserveScrollAndFocus(containerEl, mutateDomFn, opts = {}) {
  if (typeof mutateDomFn !== 'function') return undefined;
  if (!containerEl) return mutateDomFn();
  const snap = capturePreservationSnapshot(containerEl, opts);
  try {
    return mutateDomFn();
  } finally {
    restorePreservationSnapshot(containerEl, snap, opts);
  }
}
