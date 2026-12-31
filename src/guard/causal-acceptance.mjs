// @requirement REQ-STUDIO-039
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261224-2
// @spec SPEC-STUDIO-20261225
// CHG-V018-03 闭环因果时序核收共享解析模块：check-gates CLI 与 Studio 阶段⑤门禁 API 共用。
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { captureDirtyHash, captureRunsSnapshot } from '../runtime-store/run-snapshot.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store/core.mjs';
import {
  AGENTS_MANAGED_BLOCK_UPDATE_ACTION,
  STUDIO_GUARD_ACTOR,
  readGuardAuditEvents,
  verifyGuardAuditChain,
} from './guard-audit-chain.mjs';
import { auditCommittedRange, collectControlledCommitEntries, collectMatchingControlledCommitEntries, readFixedGitHead } from './causal-commit-audit.mjs';
import { selectPrimaryRunRecord } from './causal-run-records.mjs';
export { selectPrimaryRunRecord } from './causal-run-records.mjs';
export const CHECK_GATES_SCHEMA_VERSION = '2.0';
export const CAUSAL_ACCEPTANCE_SCHEMA_VERSION = '1.0';
export const CAUSAL_VERDICTS = Object.freeze(['PASS', 'UNMANAGED_EDITS', 'UNKNOWN']);
export const CAUSAL_ANOMALY_ORDER = Object.freeze([
  'OUTSIDE_CONTROLLED_SESSION',
  'OBSERVED_OUT_OF_SCOPE_WRITE',
  'RESCUE_WINDOW_EDIT',
  'GUARD_CLOSED_OR_UNREADABLE',
  'COMMITTED_UNATTRIBUTED',
  'HISTORY_REWRITTEN',
  'COMMITTED_HASH_MISMATCH',
  'LIVE_HEAD_DRIFTED',
  'RECORDED_HEAD_MISMATCH',
  'END_ENTRIES_UNREADABLE',
]);
export const CAUSAL_ROW_SPECS = Object.freeze([
  Object.freeze({ rowKey: 'session_start_snapshot', label: '受控会话起点快照' }),
  Object.freeze({ rowKey: 'controlled_write_scope_and_guard_events', label: '受控写入范围与护栏事件' }),
  Object.freeze({ rowKey: 'session_end_snapshot', label: '受控会话终点快照' }),
  Object.freeze({ rowKey: 'change_attribution_and_external_imports', label: '差异归因与外部导入文件' }),
  Object.freeze({ rowKey: 'gate_verdict', label: '门禁裁决' }),
]);
export const REMOTE_GUARD_AUDIT_REL = '.skill-family-studio/guard-audit.jsonl';
const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const VALID_ANOMALY_SET = new Set(CAUSAL_ANOMALY_ORDER);
const GUARD_ANOMALY_EVENTS = new Set(['OBSERVED_OUT_OF_SCOPE_WRITE', 'OUT_OF_SCOPE_WRITE', 'UNAUTHORIZED_PATH_WRITE']);
const RESCUE_EDIT_EVENTS = new Set(['RESCUE_WINDOW_EDIT']);
const GUARD_CLOSED_EVENTS = new Set(['GUARD_CLOSED_OR_UNREADABLE', 'GUARD_DISABLE_ALLOWED']);
function normalizeRelPath(raw) {
  return String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}
function normalizeRealPath(raw) {
  if (!raw) return '';
  return resolve(String(raw)).replace(/\\/g, '/').replace(/\/+$/, '');
}
async function isVerifiedNonSymlinkInboxRelPath(repoRealNorm, rawRelPath) {
  const p = normalizeRelPath(rawRelPath);
  if (!p || p.includes('\0') || p.startsWith('/')) return false;
  const segs = p.split('/');
  if (segs[0] !== '.artifact-inbox' || segs.some(s => !s || s === '.' || s === '..')) return false;
  if (!repoRealNorm) return true;
  const absRepo = await realpath(resolve(repoRealNorm)).catch(() => resolve(repoRealNorm));
  let cur = absRepo, deepestExisting = null;
  for (const seg of segs) {
    cur = join(cur, seg);
    const st = await lstat(cur).catch(err => (err?.code === 'ENOENT' ? null : 'ERR'));
    if (st === 'ERR') return false;
    if (!st) break;
    if (st.isSymbolicLink()) return false;
    deepestExisting = cur;
  }
  if (!deepestExisting) return true;
  const realTarget = await realpath(deepestExisting).catch(() => null);
  const inboxBase = join(absRepo, '.artifact-inbox');
  if (!realTarget) return false;
  const relToInbox = relative(inboxBase, realTarget);
  return relToInbox === '' || (!relToInbox.startsWith('..') && !isAbsolute(relToInbox));
}
function toIsoOrNull(raw) {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}
function parseTimeMs(raw) {
  if (!raw) return null;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : null;
}
function sortStrings(list) {
  return [...new Set((Array.isArray(list) ? list : []).map(normalizeRelPath).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
}
function projectSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const head = typeof raw.head === 'string' && raw.head.trim() ? raw.head.trim() : null;
  const dirtyHash = typeof raw.dirtyHash === 'string' && raw.dirtyHash.trim() ? raw.dirtyHash.trim() : null;
  const runsHash = typeof raw.runsHash === 'string' && raw.runsHash.trim() ? raw.runsHash.trim() : null;
  if (head === null && dirtyHash === null && runsHash === null) return null;
  return { head, dirtyHash, runsHash };
}
function extractDirtyEntries(rawSnapshot) {
  if (!rawSnapshot || typeof rawSnapshot !== 'object') return null;
  const list = rawSnapshot.dirtyEntries ?? rawSnapshot.entries ?? rawSnapshot.statusEntries;
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const p = normalizeRelPath(item);
      if (p) out.push({ path: p, status: '??', sourcePath: null, kind: 'file', digest: null });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const p = normalizeRelPath(item.path ?? item.relPath ?? item.file);
    if (!p) continue;
    const status = typeof item.status === 'string' ? item.status : '';
    out.push({
      path: p,
      status,
      sourcePath: item.sourcePath != null ? normalizeRelPath(item.sourcePath) : null,
      kind: item.kind || (status.includes('D') ? 'deleted' : 'file'),
      digest: item.digest ?? item.contentSha256 ?? item.sha256 ?? null,
    });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}
function extractRunsEntries(rawSnapshot) {
  if (!rawSnapshot || typeof rawSnapshot !== 'object') return null;
  const list = rawSnapshot.runsEntries ?? rawSnapshot.runsFiles ?? rawSnapshot.runs?.files;
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const p = normalizeRelPath(item);
      if (p) out.push({ path: p, size: null, contentSha256: null });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const p = normalizeRelPath(item.path ?? item.relPath ?? item.file);
    if (!p) continue;
    out.push({
      path: p,
      size: item.size ?? null,
      contentSha256: item.contentSha256 ?? item.sha256 ?? null,
    });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}
function entrySignature(entry) {
  return [entry.status || '', entry.sourcePath || '', entry.kind || '', entry.digest ?? ''].join('|');
}
function diffEntries(before, after) {
  if (!before || !after) return null;
  const beforeMap = new Map(before.map(e => [e.path, e]));
  const afterMap = new Map(after.map(e => [e.path, e]));
  const changes = new Map();
  for (const [p, entry] of afterMap.entries()) {
    const prev = beforeMap.get(p);
    if (!prev || entrySignature(prev) !== entrySignature(entry)) {
      changes.set(p, { path: p, entry, previous: prev || null });
    }
  }
  for (const [p, entry] of beforeMap.entries()) {
    if (!afterMap.has(p)) {
      changes.set(p, { path: p, entry: { ...entry, kind: 'deleted', status: entry.status || ' D' }, previous: entry });
    }
  }
  return changes;
}
function inferChangeKind(entry, before, after) {
  const status = String(entry?.status || '');
  if (status.includes('??')) return 'untracked';
  if (status.includes('R')) return 'renamed';
  if (status.includes('A') || (!before && after)) return 'added';
  if (status.includes('D') || entry?.kind === 'deleted') return 'deleted';
  if (!after && before) return 'deleted';
  return 'modified';
}
async function resolveCausalRuntimeDir({ repoReal, homeDir, runtimeBaseDir }) {
  try {
    const layout = await resolveStudioRuntimeLayout({
      workspaceRoot: repoReal || '.',
      homeDir: homeDir ?? null,
      runtimeBaseDir: runtimeBaseDir ?? null,
    });
    return layout.runtimeDir;
  } catch {
    return null;
  }
}
async function inspectGuardContext({ runtimeDir, auditFile = null, guardStateFile = null }) {
  const file = auditFile || (runtimeDir ? join(runtimeDir, 'guard-audit.jsonl') : null);
  const statePath = guardStateFile || (runtimeDir ? join(runtimeDir, 'guard-state.json') : null);
  let stateReadable = true;
  let state = { enabled: true, mode: 'enforce' };
  if (statePath) {
    const st = await lstat(statePath).catch(() => null);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) {
        stateReadable = false;
      } else {
        try {
          const parsed = JSON.parse(await readFile(statePath, 'utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            stateReadable = false;
          } else {
            state = {
              enabled: parsed.enabled !== false,
              mode: parsed.mode === 'observe' ? 'observe' : 'enforce',
            };
          }
        } catch {
          stateReadable = false;
        }
      }
    }
  }
  let auditReadable = true;
  let auditChainBroken = false;
  let auditEvents = [];
  if (file) {
    const st = await lstat(file).catch(() => null);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) {
        auditReadable = false;
      } else {
        try {
          auditEvents = readGuardAuditEvents(file);
          const verified = verifyGuardAuditChain(auditEvents);
          if (!verified.ok) {
            auditReadable = false;
            auditChainBroken = true;
          }
        } catch {
          auditReadable = false;
        }
      }
    }
  }
  return {
    auditFile: file,
    state,
    stateReadable,
    auditReadable,
    auditChainBroken,
    auditEvents,
    readable: stateReadable && auditReadable,
  };
}
function eventRelatedToRun(event, primary) {
  if (!primary) return true;
  const runId = primary.runId;
  if (event?.activeRunId && event.activeRunId !== runId) return false;
  if (event?.runId && event.runId !== runId) return false;
  if (event?.activeRunId === runId || event?.runId === runId) return true;
  if (!event?.activeRunId && !event?.runId && !GUARD_CLOSED_EVENTS.has(String(event?.event || ''))) return true;
  const eventMs = parseTimeMs(event?.ts);
  const startMs = parseTimeMs(primary.startedAt);
  const endMs = parseTimeMs(primary.endedAt ?? primary.finishedAt) ?? Date.now();
  if (eventMs === null || startMs === null) return true;
  return eventMs >= startMs - 1000 && eventMs <= endMs + 1000;
}
function isAuthorizedAgentsManagedBlockAudit(event, filePath) {
  if (normalizeRelPath(filePath).toLowerCase() !== 'agents.md') return false;
  if (!event || typeof event !== 'object') return false;
  if (event.actor !== STUDIO_GUARD_ACTOR) return false;
  const action = String(event.action || '').toLowerCase();
  if (action !== String(AGENTS_MANAGED_BLOCK_UPDATE_ACTION).toLowerCase()
    && !/managed.?block/.test(action) && !/update-agents/.test(action)) {
    return false;
  }
  const before = typeof event.outsideBlockHashBefore === 'string' ? event.outsideBlockHashBefore.trim() : '';
  const after = typeof event.outsideBlockHashAfter === 'string' ? event.outsideBlockHashAfter.trim() : '';
  if (!before || !after || before !== after) return false;
  const targets = Array.isArray(event.targets) ? event.targets.map(normalizeRelPath) : [];
  if (targets.length > 0 && !targets.some(t => t.toLowerCase() === 'agents.md')) return false;
  return true;
}
function pathBelongsToRunId(relPath, runId) {
  if (!runId) return false;
  const clean = normalizeRelPath(relPath);
  if (!clean) return false;
  const segs = clean.split('/');
  if (segs.includes(runId)) return true;
  const leaf = segs[segs.length - 1] || '';
  return leaf === runId || leaf.startsWith(`${runId}.`) || leaf.startsWith(`${runId}-`) || clean.includes(runId);
}
function normalizeRunsEntries(list) {
  if (!Array.isArray(list)) return [];
  return list.map(item => ({
    path: normalizeRelPath(item?.path ?? item),
    size: item?.size ?? null,
    contentSha256: item?.contentSha256 ?? item?.sha256 ?? null,
  })).filter(e => e.path).sort((a, b) => a.path.localeCompare(b.path));
}
function diffRunsFiles(before, after) {
  if (!before || !after) return null;
  const map = new Map(before.map(e => [e.path, e]));
  const out = new Map();
  for (const entry of after) {
    const prev = map.get(entry.path);
    const sig = e => `${e.size ?? ''}|${e.contentSha256 ?? ''}`;
    if (!prev || sig(prev) !== sig(entry)) out.set(entry.path, entry);
  }
  for (const entry of before) if (!after.some(e => e.path === entry.path)) out.set(entry.path, { ...entry, deleted: true });
  return out;
}
function makeRow(spec, { verdict, summary, time = null, snapshot = null, files = [], evidence = [] }) {
  return {
    rowKey: spec.rowKey,
    label: spec.label,
    verdict,
    summary: String(summary || '').trim() || '无可用的因果证据说明。',
    time: time ?? null,
    snapshot,
    files: sortStrings(files),
    evidence: Array.isArray(evidence) ? evidence : [],
  };
}
function aggregateVerdict(anomalies, evidenceRows) {
  if (Array.isArray(anomalies) && anomalies.length > 0) return 'UNMANAGED_EDITS';
  let hasUnknown = false;
  for (const row of evidenceRows) {
    if (row?.verdict === 'UNMANAGED_EDITS') return 'UNMANAGED_EDITS';
    if (row?.verdict === 'UNKNOWN') hasUnknown = true;
  }
  return hasUnknown ? 'UNKNOWN' : 'PASS';
}
function deriveAffectedHead(startHead, endHead) {
  if (!startHead || !endHead) return null;
  return endHead;
}
function snapshotEvidence(runId, phase) {
  if (!runId) return [];
  return [
    { kind: 'run-record', ref: `.skill-family-studio/run-records/${runId}.json#${phase}` },
    { kind: 'snapshot', ref: `${runId}:${phase}` },
  ];
}
/**
 * 构建冻结因果核收结构（Schema 1.0，固定 5 行 × 8 字段）。
 */
export async function buildCausalAcceptance({
  repoReal = null,
  repoId = null,
  runtimeDir = null,
  homeDir = null,
  runtimeBaseDir = null,
  runId = null,
  now = new Date(),
  auditFile = null,
  guardStateFile = null,
  records = null,
  skipLiveCapture = false,
} = {}) {
  const repoRealNorm = repoReal ? normalizeRealPath(repoReal) : null;
  let effectiveRuntimeDir = runtimeDir ? resolve(String(runtimeDir)) : null;
  if (!effectiveRuntimeDir && repoRealNorm) {
    effectiveRuntimeDir = await resolveCausalRuntimeDir({ repoReal: repoRealNorm, homeDir, runtimeBaseDir });
  }
  const selection = await selectPrimaryRunRecord({
    runtimeDir: effectiveRuntimeDir,
    repoId,
    repoRealpath: repoRealNorm,
    runId,
    records,
  });
  const primary = selection.primaryRecord;
  const primaryRunId = primary?.runId || null;
  const startSnapRaw = primary?.startSnapshot || null;
  const endSnapRaw = primary?.endSnapshot || null;
  const startSnap = projectSnapshot(startSnapRaw);
  const endSnap = projectSnapshot(endSnapRaw);
  const startedAt = toIsoOrNull(primary?.startedAt);
  const finishedAt = toIsoOrNull(primary?.finishedAt ?? primary?.endedAt);
  const endedAt = finishedAt;
  const guard = await inspectGuardContext({
    runtimeDir: effectiveRuntimeDir,
    auditFile,
    guardStateFile,
  });
  const relatedEvents = guard.auditEvents.filter(ev => ev && !ev.__parseError && eventRelatedToRun(ev, primary));
  const observedTargets = [];
  const rescueTargets = [];
  const rescueEditTargetSet = new Set();
  let guardClosedOrUnreadable = !guard.readable || guard.state.enabled === false;
  for (const ev of relatedEvents) {
    const evName = String(ev.event || '');
    if (GUARD_CLOSED_EVENTS.has(evName)) guardClosedOrUnreadable = true;
    if (GUARD_ANOMALY_EVENTS.has(evName)) {
      for (const t of (Array.isArray(ev.targets) ? ev.targets : [])) observedTargets.push(normalizeRelPath(t));
    }
    if (RESCUE_EDIT_EVENTS.has(evName)) {
      for (const t of (Array.isArray(ev.targets) ? ev.targets : [])) {
        const np = normalizeRelPath(t);
        rescueTargets.push(np);
        if (np) rescueEditTargetSet.add(np);
      }
    }
    if (evName === 'RESCUE_WINDOW_START') {
      for (const t of (Array.isArray(ev.targets) ? ev.targets : [])) rescueTargets.push(normalizeRelPath(t));
    }
  }
  const observedTargetSet = new Set(observedTargets.filter(Boolean));
  const rescueTargetSet = new Set(rescueTargets.filter(Boolean));
  const authorizedAgentsAudit = guard.auditEvents.some(ev => ev && !ev.__parseError
    && (!primary || eventRelatedToRun(ev, primary) || ev.actor === STUDIO_GUARD_ACTOR)
    && isAuthorizedAgentsManagedBlockAudit(ev, 'AGENTS.md'));
  const cliAgentsAuthorizedTargets = new Set();
  const controlledAuditTargets = new Set();
  const allowedAuditTargets = new Set();
  for (const ev of relatedEvents) {
    const evName = String(ev.event || '');
    const targets = Array.isArray(ev.targets) ? ev.targets.map(normalizeRelPath).filter(Boolean) : [];
    if (evName === 'AGENTS_MD_CLI_WRITE_AUTHORIZED' && ev.blockPreserved !== false) {
      for (const t of targets) cliAgentsAuthorizedTargets.add(t);
    }
    if (ev.decision === 'allow' && !GUARD_ANOMALY_EVENTS.has(evName) && !RESCUE_EDIT_EVENTS.has(evName)) {
      for (const t of targets) {
        if (evName === 'CONTROLLED_WRITE_ALLOWED' || evName === 'TRUSTED_AGENTS_LOCK_ACCESS' || !evName) {
          controlledAuditTargets.add(t);
        }
        allowedAuditTargets.add(t);
      }
    }
  }
  // 无受控主运行记录时，起止快照均缺失，任何实时工作区/.runs 扫描都无法归属到受控会话；
  // 跳过高成本实时扫描，避免阶段⑤只读接口在大型历史 .runs 目录上阻塞事件循环。
  const canCaptureLive = !skipLiveCapture && Boolean(repoRealNorm) && Boolean(primary);
  const liveDirty = canCaptureLive
    ? captureDirtyHash(repoRealNorm)
    : { dirtyHash: null, dirtyEntries: [], statusReadable: false };
  const liveRuns = canCaptureLive
    ? captureRunsSnapshot(repoRealNorm)
    : { runsHash: null, files: [] };
  const startEntries = extractDirtyEntries(startSnapRaw);
  const endEntries = extractDirtyEntries(endSnapRaw);
  const currentEntries = Array.isArray(liveDirty.dirtyEntries) && liveDirty.dirtyEntries.length >= 0
    ? liveDirty.dirtyEntries.map(e => ({ ...e, path: normalizeRelPath(e.path) })).filter(e => e.path)
    : null;
  const liveStatusReadable = Boolean(liveDirty.statusReadable);
  const candidateChanges = new Map();
  if (startEntries && endEntries) {
    const during = diffEntries(startEntries, endEntries);
    for (const [p, change] of (during || new Map()).entries()) {
      candidateChanges.set(p, { ...change, stage: 'during' });
    }
  }
  if (endEntries && currentEntries && liveStatusReadable) {
    const after = diffEntries(endEntries, currentEntries);
    for (const [p, change] of (after || new Map()).entries()) {
      candidateChanges.set(p, { ...change, stage: 'after' });
    }
  } else if (!endEntries && currentEntries && liveStatusReadable && endSnap) {
    const after = startEntries ? diffEntries(startEntries, currentEntries) : null;
    if (after) {
      for (const [p, change] of after.entries()) candidateChanges.set(p, { ...change, stage: 'after' });
    } else if (liveDirty.dirtyHash && endSnap.dirtyHash && liveDirty.dirtyHash !== endSnap.dirtyHash) {
      for (const entry of currentEntries) {
        candidateChanges.set(entry.path, { path: entry.path, entry, previous: null, stage: 'after' });
      }
    }
  }
  let attributionUnreadable = false;
  if (primary && startSnap && endSnap) {
    const hasEntries = Boolean((startEntries || endEntries) || (liveStatusReadable && currentEntries));
    if (!hasEntries) {
      if ((startSnap.dirtyHash && endSnap.dirtyHash && startSnap.dirtyHash !== endSnap.dirtyHash)
        || (liveStatusReadable && liveDirty.dirtyHash && endSnap.dirtyHash && liveDirty.dirtyHash !== endSnap.dirtyHash)) {
        attributionUnreadable = true;
      }
    }
  }
  const unmanagedFiles = [];
  const allowedChangedPaths = [];
  const seenUnmanaged = new Set();
  const pushUnmanaged = (path, changeKind, anomaly, affectedHead) => {
    const p = normalizeRelPath(path);
    if (!p || seenUnmanaged.has(p)) return;
    seenUnmanaged.add(p);
    unmanagedFiles.push({
      path: p,
      changeKind: ['modified', 'added', 'deleted', 'renamed', 'untracked'].includes(changeKind) ? changeKind : 'modified',
      anomaly: VALID_ANOMALY_SET.has(anomaly) ? anomaly : 'OUTSIDE_CONTROLLED_SESSION',
      affectedHead: affectedHead ?? null,
    });
  };
  const anomaliesPre = new Set();
  const commitMeta = primary?.controlledGitCommit || primary?.controlledCommit || null;
  const liveHeadRes = repoRealNorm ? await readFixedGitHead(repoRealNorm) : { ok: false, head: null };
  const liveHeadStart = liveHeadRes.ok ? liveHeadRes.head : null;
  const hasCommitMeta = Boolean(commitMeta);
  const commitBaseHead = hasCommitMeta
    ? (commitMeta.baseHead || commitMeta.parentHead || startSnap?.head || endSnap?.head || null)
    : (endSnap?.head || null);
  const recordedHead = commitMeta?.recordedHead || primary?.recordedHead || null;
  const needsCommitAudit = Boolean(repoRealNorm && primary && (hasCommitMeta || (liveHeadStart && commitBaseHead && liveHeadStart !== commitBaseHead)));
  const commitErrors = new Set();
  const commitExplainedPathSet = new Set();
  const commitUnattributed = [];
  let commitAuditInfo = null;
  if (needsCommitAudit) {
    const metaEntries = Array.isArray(commitMeta?.entries) ? commitMeta.entries : (Array.isArray(commitMeta?.changes) ? commitMeta.changes : null);
    const startEntriesForCommit = extractDirtyEntries(primary?.startSnapshot);
    const metaPathSet = new Set((Array.isArray(metaEntries) ? metaEntries : [])
      .map(e => String(e?.path ?? e?.relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean));
    const matchingControlledCommitEntries = !hasCommitMeta
      ? collectMatchingControlledCommitEntries(selection?.repoRecords, commitBaseHead, liveHeadStart)
      : [];
    const baselineEntries = hasCommitMeta
      ? (Array.isArray(metaEntries) ? collectControlledCommitEntries((Array.isArray(startEntriesForCommit) ? startEntriesForCommit : []).filter(e => metaPathSet.has(e.path)), metaEntries) : null)
      : (matchingControlledCommitEntries.length > 0 ? collectControlledCommitEntries(endEntries || [], matchingControlledCommitEntries) : endEntries);
    let audit = null;
    if (!liveHeadStart) commitErrors.add('HISTORY_REWRITTEN');
    else if (recordedHead && liveHeadStart !== recordedHead) commitErrors.add('RECORDED_HEAD_MISMATCH');
    else if (baselineEntries === null) commitErrors.add('END_ENTRIES_UNREADABLE');
    else {
      audit = await auditCommittedRange({
        repoReal: repoRealNorm,
        baseHead: commitBaseHead,
        liveHead: liveHeadStart,
        controlledEntries: collectControlledCommitEntries(baselineEntries),
        recordedHead,
        requireRecordedHead: Boolean(recordedHead),
      });
      commitAuditInfo = audit;
      if (audit.historyRewritten || audit.notAncestor || audit.mergeCommit) commitErrors.add('HISTORY_REWRITTEN');
      if (audit.reason === 'RECORDED_HEAD_MISMATCH') commitErrors.add('RECORDED_HEAD_MISMATCH');
      for (const u of audit.unattributed) {
        pushUnmanaged(u.path, u.changeKind, 'COMMITTED_UNATTRIBUTED', liveHeadStart);
        commitUnattributed.push({ path: u.path, changeKind: u.changeKind, status: u.status || null });
      }
      for (const hm of audit.hashMismatches) pushUnmanaged(hm.path, 'modified', 'COMMITTED_HASH_MISMATCH', liveHeadStart);
      for (const a of audit.attributed) if (a.verified) commitExplainedPathSet.add(a.path);
      for (const w of audit.whitelisted) commitExplainedPathSet.add(w.path);
    }
    if (repoRealNorm) {
      const liveHeadEndRes = await readFixedGitHead(repoRealNorm);
      if (!liveHeadEndRes.ok || !liveHeadStart || liveHeadEndRes.head !== liveHeadStart) commitErrors.add('LIVE_HEAD_DRIFTED');
    }
  }
  for (const anom of commitErrors) anomaliesPre.add(anom);
  const rangeAffectedHead = deriveAffectedHead(startSnap?.head ?? null, endSnap?.head ?? null);
  for (const change of candidateChanges.values()) {
    const p = normalizeRelPath(change.path);
    if (!p) continue;
    if (commitExplainedPathSet.has(p) && !(currentEntries || []).some(e => e.path === p)) continue;
    if (p === '.skill-family-studio' || p.startsWith('.skill-family-studio/')) continue;
    if (p.startsWith('.runs/')) continue;
    const changeKind = inferChangeKind(change.entry, change.previous, change.entry);
    const lower = p.toLowerCase();
    const isRootAgents = lower === 'agents.md';
    const isAllowedScope = await isVerifiedNonSymlinkInboxRelPath(repoRealNorm, p);
    if (observedTargetSet.has(p)) {
      pushUnmanaged(p, changeKind, 'OBSERVED_OUT_OF_SCOPE_WRITE', rangeAffectedHead);
      continue;
    }
    if (rescueTargetSet.has(p)) {
      pushUnmanaged(p, changeKind, 'RESCUE_WINDOW_EDIT', rangeAffectedHead);
      continue;
    }
    if (change.stage === 'after') {
      if (isRootAgents && authorizedAgentsAudit) { allowedChangedPaths.push(p); continue; }
      if (isAllowedScope) continue;
      pushUnmanaged(p, changeKind, 'OUTSIDE_CONTROLLED_SESSION', rangeAffectedHead);
      continue;
    }
    if (isRootAgents && (authorizedAgentsAudit || cliAgentsAuthorizedTargets.has(p) || controlledAuditTargets.has(p) || allowedAuditTargets.has(p) || (primary && startSnap && endSnap))) {
      allowedChangedPaths.push(p);
      continue;
    }
    if (isAllowedScope || controlledAuditTargets.has(p) || allowedAuditTargets.has(p)) {
      allowedChangedPaths.push(p);
      continue;
    }
    pushUnmanaged(p, changeKind, 'OUTSIDE_CONTROLLED_SESSION', rangeAffectedHead);
  }
  for (const target of observedTargetSet) {
    if (!target || target.startsWith('.runs/')) continue;
    const liveEntry = (currentEntries || []).find(e => e.path === target) || null;
    pushUnmanaged(target, inferChangeKind(liveEntry || { status: '' }, null, liveEntry), 'OBSERVED_OUT_OF_SCOPE_WRITE', rangeAffectedHead);
  }
  for (const target of rescueEditTargetSet) {
    if (!target || target.startsWith('.runs/')) continue;
    const liveEntry = (currentEntries || []).find(e => e.path === target) || null;
    pushUnmanaged(target, inferChangeKind(liveEntry || { status: '' }, null, liveEntry), 'RESCUE_WINDOW_EDIT', rangeAffectedHead);
  }
  const runsControlled = [];
  const runsExternal = [];
  const startRunsEntries = extractRunsEntries(startSnapRaw);
  const endRunsEntries = extractRunsEntries(endSnapRaw);
  const liveRunsEntries = normalizeRunsEntries(liveRuns.files);
  const candidateRuns = new Map();
  if (startRunsEntries && endRunsEntries) {
    for (const [p, e] of (diffRunsFiles(startRunsEntries, endRunsEntries) || new Map()).entries()) candidateRuns.set(p, e);
  }
  if (endRunsEntries && liveRunsEntries.length >= 0 && liveStatusReadable) {
    for (const [p, e] of (diffRunsFiles(endRunsEntries, liveRunsEntries) || new Map()).entries()) candidateRuns.set(p, e);
  }
  if (candidateRuns.size === 0) {
    const noSnapshotEntries = !startRunsEntries && !endRunsEntries;
    const hasLiveRuns = liveRunsEntries.length > 0;
    if (hasLiveRuns) {
      if (startSnap && endSnap) {
        const hashesUnchanged = startSnap.runsHash === endSnap.runsHash && liveRuns.runsHash === endSnap.runsHash;
        if (noSnapshotEntries && hashesUnchanged) {
          // 无新增 .runs 文件
        } else if (noSnapshotEntries && (startSnap.runsHash !== endSnap.runsHash || liveRuns.runsHash !== endSnap.runsHash)) {
          for (const entry of liveRunsEntries) candidateRuns.set(entry.path, entry);
        }
      } else if (!startSnap && !endSnap) {
        for (const entry of liveRunsEntries) candidateRuns.set(entry.path, entry);
      }
    }
  }
  for (const rel of [...candidateRuns.keys()].sort((a, b) => a.localeCompare(b))) {
    const relNorm = normalizeRelPath(rel).replace(/^\.runs\//, '');
    const relPath = `.runs/${relNorm}`;
    const entry = candidateRuns.get(rel);
    if (entry?.deleted) continue;
    if (primaryRunId && pathBelongsToRunId(relPath, primaryRunId)) {
      runsControlled.push({ path: relPath, runId: primaryRunId });
    } else {
      runsExternal.push({ path: relPath, runId: null });
    }
  }
  for (const p of runsControlled.map(e => e.path)) {
    allowedChangedPaths.push(p);
    controlledAuditTargets.add(p);
  }
  for (const p of allowedChangedPaths) controlledAuditTargets.add(p);
  const controlledFiles = sortStrings([
    ...controlledAuditTargets,
    ...runsControlled.map(e => e.path),
  ]).filter(p => !p.startsWith('.skill-family-studio/'));
  const anomaliesSet = new Set([...anomaliesPre]);
  for (const file of unmanagedFiles) anomaliesSet.add(file.anomaly);
  if (observedTargetSet.size > 0) anomaliesSet.add('OBSERVED_OUT_OF_SCOPE_WRITE');
  if (rescueEditTargetSet.size > 0 || [...candidateChanges.keys()].some(p => rescueTargetSet.has(p))) anomaliesSet.add('RESCUE_WINDOW_EDIT');
  if (guardClosedOrUnreadable) anomaliesSet.add('GUARD_CLOSED_OR_UNREADABLE');
  const anomalies = CAUSAL_ANOMALY_ORDER.filter(a => anomaliesSet.has(a));
  unmanagedFiles.sort((a, b) => a.path.localeCompare(b.path));
  const rows = [];
  // 行 0：起点快照
  {
    const spec = CAUSAL_ROW_SPECS[0];
    const available = Boolean(startSnap);
    rows.push(makeRow(spec, {
      verdict: available ? 'PASS' : 'UNKNOWN',
      summary: available
        ? '已捕获受控会话起点快照。'
        : (primary ? '受控会话起点快照缺失，无法判定起点状态。' : '未找到可用的受控会话运行记录，起点快照不可得。'),
      time: startedAt,
      snapshot: startSnap,
      files: [],
      evidence: snapshotEvidence(primaryRunId, 'start'),
    }));
  }
  // 行 1：受控写入范围与护栏事件
  {
    const spec = CAUSAL_ROW_SPECS[1];
    const guardRelatedAnomalies = [];
    if (observedTargetSet.size > 0) guardRelatedAnomalies.push('OBSERVED_OUT_OF_SCOPE_WRITE');
    if (rescueTargets.some(t => t && candidateChanges.has(t)) || relatedEvents.some(ev => RESCUE_EDIT_EVENTS.has(String(ev.event || '')))) {
      guardRelatedAnomalies.push('RESCUE_WINDOW_EDIT');
    }
    if (guardClosedOrUnreadable) guardRelatedAnomalies.push('GUARD_CLOSED_OR_UNREADABLE');
    const verdict = guardRelatedAnomalies.length > 0 ? 'UNMANAGED_EDITS' : 'PASS';
    const latestEventMs = relatedEvents
      .map(ev => parseTimeMs(ev.ts))
      .filter(ms => ms !== null)
      .sort((a, b) => b - a)[0];
    const time = latestEventMs !== undefined ? new Date(latestEventMs).toISOString() : endedAt;
    rows.push(makeRow(spec, {
      verdict,
      summary: verdict === 'PASS'
        ? '受控写入均落在允许路径，未发现护栏关闭或不可读事件。'
        : `护栏审计命中异常：${sortStrings(guardRelatedAnomalies).join('、') || 'UNMANAGED_EDITS'}。`,
      time,
      snapshot: null,
      files: controlledFiles,
      evidence: [{ kind: 'guard-audit', ref: REMOTE_GUARD_AUDIT_REL }],
    }));
  }
  // 行 2：终点快照
  {
    const spec = CAUSAL_ROW_SPECS[2];
    const available = Boolean(endSnap);
    rows.push(makeRow(spec, {
      verdict: available ? 'PASS' : 'UNKNOWN',
      summary: available
        ? '已捕获受控会话终点快照。'
        : (primary ? '受控会话仍运行或终点快照缺失，无法判定会话结果。' : '未找到可用的受控会话运行记录，终点快照不可得。'),
      time: endedAt,
      snapshot: endSnap,
      files: [],
      evidence: snapshotEvidence(primaryRunId, 'end'),
    }));
  }
  // 行 3：差异归因与外部导入文件
  {
    const spec = CAUSAL_ROW_SPECS[3];
    let verdict;
    let summary;
    if (anomalies.length > 0 || unmanagedFiles.length > 0) {
      verdict = 'UNMANAGED_EDITS';
      if (anomalies.includes('COMMITTED_UNATTRIBUTED')) summary = `发现已提交但未归属至受控因果记录的变更：${commitUnattributed.map(u => u.path).join('、') || 'COMMITTED_UNATTRIBUTED'}。`;
      else if (anomalies.includes('OUTSIDE_CONTROLLED_SESSION')) summary = '发现受控会话区间外且无 runId 归属的仓库改动。';
      else summary = `发现非受控改动或异常：${anomalies.join('、') || 'UNMANAGED_EDITS'}。`;
    } else if (!primary || !startSnap || !endSnap || attributionUnreadable) {
      verdict = 'UNKNOWN';
      summary = '起止快照缺失或差异归因证据不可读，无法判定改动归属。';
    } else {
      verdict = 'PASS';
      summary = runsExternal.length > 0
        ? `受控写入范围内无未管理改动；外部导入 ${runsExternal.length} 个 .runs 文件。`
        : '受控写入范围内无未管理改动，未发现外部导入异常。';
    }
    const rowEvidence = anomalies.map(a => ({ kind: 'anomaly', ref: a }));
    for (const item of runsExternal) rowEvidence.push({ kind: 'provenance', ref: item.path });
    if (primaryRunId) rowEvidence.push({ kind: 'run-record', ref: `.skill-family-studio/run-records/${primaryRunId}.json` });
    rows.push(makeRow(spec, {
      verdict,
      summary,
      time: endedAt,
      snapshot: null,
      files: sortStrings([...unmanagedFiles.map(f => f.path), ...runsExternal.map(e => e.path)]),
      evidence: rowEvidence,
    }));
  }
  const evidenceRows = rows.slice(0, 4);
  const verdict = aggregateVerdict(anomalies, evidenceRows);
  // 行 4：门禁裁决（仅单向投影顶层 verdict，不参与聚合）
  {
    const spec = CAUSAL_ROW_SPECS[4];
    rows.push(makeRow(spec, {
      verdict,
      summary: verdict === 'UNMANAGED_EDITS'
        ? '硬标 UNMANAGED_EDITS，独立退出码 20 优先于普通门禁失败。'
        : (verdict === 'UNKNOWN'
          ? '因果证据不完整，门禁不得放行，按 UNKNOWN 阻断。'
          : '因果证据完整，门禁按既有规则继续裁决。'),
      time: (now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()).toISOString(),
      snapshot: null,
      files: [],
      evidence: [{ kind: 'gate-result', ref: `check-gates:${verdict}` }],
    }));
  }
  const snapshotRange = primary
    ? { startedAt, endedAt, startHead: startSnap?.head ?? null, endHead: endSnap?.head ?? null, startDirtyHash: startSnap?.dirtyHash ?? null, endDirtyHash: endSnap?.dirtyHash ?? null, startRunsHash: startSnap?.runsHash ?? null, endRunsHash: endSnap?.runsHash ?? null, affectedHead: rangeAffectedHead }
    : { startedAt: null, endedAt: null, startHead: null, endHead: null, startDirtyHash: null, endDirtyHash: null, startRunsHash: null, endRunsHash: null, affectedHead: null };
  return {
    schemaVersion: CAUSAL_ACCEPTANCE_SCHEMA_VERSION,
    rows,
    verdict,
    anomalies,
    unmanagedEdits: {
      unmanagedFiles,
      snapshotRange,
      ...(needsCommitAudit ? {
        commitAudit: {
          baseHead: commitBaseHead,
          recordedHead,
          liveHead: liveHeadStart,
          changedPaths: commitAuditInfo?.changed?.map(c => c.path) || [],
          unattributed: commitUnattributed,
          hashMismatches: commitAuditInfo?.hashMismatches || [],
          historyRewritten: commitAuditInfo?.historyRewritten === true || commitErrors.has('HISTORY_REWRITTEN'),
          recordedHeadMatched: !commitErrors.has('RECORDED_HEAD_MISMATCH'),
          liveHeadStable: !commitErrors.has('LIVE_HEAD_DRIFTED'),
          endEntriesUnreadable: commitErrors.has('END_ENTRIES_UNREADABLE'),
        },
        committedUnattributed: commitUnattributed,
      } : {}),
    },
    runsProvenance: {
      controlled: runsControlled.sort((a, b) => a.path.localeCompare(b.path)),
      externalImported: runsExternal.sort((a, b) => a.path.localeCompare(b.path)),
    },
  };
}
export const resolveCausalAcceptance = buildCausalAcceptance;
export const computeCausalAcceptance = buildCausalAcceptance;
export function summarizeCausalAcceptance(causal) {
  if (!causal || typeof causal !== 'object') return { verdict: 'UNKNOWN', anomalyCount: 0, unmanagedCount: 0 };
  return {
    verdict: causal.verdict || 'UNKNOWN',
    anomalyCount: Array.isArray(causal.anomalies) ? causal.anomalies.length : 0,
    unmanagedCount: Array.isArray(causal.unmanagedEdits?.unmanagedFiles) ? causal.unmanagedEdits.unmanagedFiles.length : 0,
  };
}
