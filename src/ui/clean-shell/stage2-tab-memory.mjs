// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 阶段②子 Tab 按 repoId 隔离记忆并跨刷新恢复

const STORAGE_PREFIX = 'studio.stage2.tab.';
const VALID_SUBVIEWS = new Set(['ledger', 'review', 'slices']);
const VALID_CLEAN_TABS = new Set(['requirements', 'graph']);

function resolveStorage(storage) {
  if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') return storage;
  try {
    const local = globalThis.localStorage;
    if (local && typeof local.getItem === 'function' && typeof local.setItem === 'function') return local;
  } catch {}
  return null;
}

function storageKey(repoId) {
  return `${STORAGE_PREFIX}${encodeURIComponent(String(repoId || '').trim())}`;
}

function normalizeTabEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const cleanTab = VALID_CLEAN_TABS.has(String(entry.cleanTab || '')) ? String(entry.cleanTab) : 'requirements';
  const subView = VALID_SUBVIEWS.has(String(entry.subView || '')) ? String(entry.subView) : 'ledger';
  return { cleanTab, subView };
}

export function readStage2TabForRepo(repoId, storage = null) {
  const rid = String(repoId || '').trim();
  const store = resolveStorage(storage);
  if (!rid || !store) return null;
  try {
    const raw = store.getItem(storageKey(rid));
    if (!raw) return null;
    return normalizeTabEntry(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeStage2TabForRepo(repoId, entry, storage = null) {
  const rid = String(repoId || '').trim();
  const norm = normalizeTabEntry(entry);
  if (!rid || !norm) return null;
  const store = resolveStorage(storage);
  if (store) {
    try { store.setItem(storageKey(rid), JSON.stringify(norm)); } catch {}
  }
  return norm;
}

export function resolveRepoStage2SubView(rq, repoId, storage = null) {
  const rid = String(repoId || '').trim();
  const byRepo = rq && typeof rq === 'object' ? rq.subViewByRepo : null;
  if (rid && byRepo && VALID_SUBVIEWS.has(String(byRepo[rid] || ''))) return String(byRepo[rid]);
  const stored = readStage2TabForRepo(rid, storage);
  if (stored && VALID_SUBVIEWS.has(stored.subView)) return stored.subView;
  if (rq && VALID_SUBVIEWS.has(String(rq.subView || ''))) return String(rq.subView);
  return 'ledger';
}

export function resolveRepoStage2CleanTab(repoId, storage = null) {
  const stored = readStage2TabForRepo(repoId, storage);
  if (stored && VALID_CLEAN_TABS.has(stored.cleanTab)) return stored.cleanTab;
  return null;
}

export function rememberStage2TabSelection(rq, repoId, entry = {}, storage = null) {
  const rid = String(repoId || '').trim();
  if (!rq || typeof rq !== 'object') return null;
  rq.subViewByRepo = rq.subViewByRepo && typeof rq.subViewByRepo === 'object' ? rq.subViewByRepo : {};
  const currentSub = resolveRepoStage2SubView(rq, rid, storage);
  const subView = VALID_SUBVIEWS.has(String(entry.subView || '')) ? String(entry.subView) : currentSub;
  const cleanTab = VALID_CLEAN_TABS.has(String(entry.cleanTab || '')) ? String(entry.cleanTab) : 'requirements';
  if (rid) rq.subViewByRepo[rid] = subView;
  rq.subView = subView;
  const written = writeStage2TabForRepo(rid, { cleanTab, subView }, storage);
  return written || { cleanTab, subView };
}

export function setRepoStage2SubView(rq, repoId, subView, storage = null) {
  if (!VALID_SUBVIEWS.has(String(subView || ''))) return null;
  return rememberStage2TabSelection(rq, repoId, { cleanTab: 'requirements', subView }, storage);
}

export const STAGE2_TAB_STORAGE_PREFIX = STORAGE_PREFIX;
