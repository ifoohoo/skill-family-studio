// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// @design design-studio-screen-specs-and-prototype-v8
// STU-1: 目标开发会话的已签收只读关联制品路径聚合纯辅助模块（零写权限提升、零占位伪造）

import { t } from '../../i18n.mjs';
import { isFrontendReviewDecisionStale } from './shared-dom.mjs';

const ALLOWED_KINDS = ['spec', 'design', 'feature', 'requirement'];
const ALLOWED_KIND_SET = new Set(ALLOWED_KINDS);
const SIGNED_OFF_STATUSES = new Set(['approved', 'verified', 'done', 'accepted']);
const EXCLUDED_STATUSES = new Set(['draft', 'planned', 'deprecated', 'abandoned', 'rework', 'changes_requested']);

const KIND_I18N_KEYS = Object.freeze({
  spec: 'orchestration.artifact_kind_spec',
  design: 'orchestration.artifact_kind_design',
  feature: 'orchestration.artifact_kind_feature',
  requirement: 'orchestration.artifact_kind_requirement',
});

function normalizeRelPath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function collectAnnotations(state) {
  if (!state || !state.annotations) return [];
  if (Array.isArray(state.annotations)) return state.annotations;
  return Object.values(state.annotations).flat();
}

function extractNodeRelationTokens(node) {
  if (!node || typeof node !== 'object') return [];
  const fields = [
    node.related_requirements,
    node.relatedRequirements,
    node.related_designs,
    node.relatedDesigns,
    node.related_features,
    node.relatedFeatures,
    node.related_specs,
    node.relatedSpecs,
    node.design_docs,
    node.designDocs,
  ];
  const tokens = [];
  for (const field of fields) {
    if (!Array.isArray(field)) continue;
    for (const item of field) {
      const val = String(item || '').trim();
      if (val) tokens.push(val);
    }
  }
  return tokens;
}

function isNodeSignedOff(node, { reviewItems, decisions, annotations, curRepoId, target }) {
  if (!node || node.isMachineContract) return false;
  const status = String(node.status || '').trim().toLowerCase();
  if (EXCLUDED_STATUSES.has(status)) return false;

  const prefix = curRepoId ? `repo:${curRepoId}:` : '';
  const nodeUid = String(node.uid || '').trim();
  const nodeCode = String(node.code || node.id || '').trim();
  const nodePath = normalizeRelPath(node.path || node.relPath || '');
  const baseName = nodePath ? nodePath.split('/').pop() : '';

  const hasOpenAnnotation = targetKeys => annotations.some(a => {
    if (!a || a.resolved) return false;
    const at = String(a.target || '').trim();
    return Boolean(at && targetKeys.has(at));
  });

  const matchedItem = reviewItems.find(it => {
    if (!it || it.isMachineContract || it.reviewScope === 'reference' || it.isTestSpec) return false;
    const itemPath = normalizeRelPath(it.path || it.relPath || '');
    const itemTarget = String(it.target || it.uid || '').trim();
    return (nodePath && itemPath === nodePath)
      || (baseName && itemPath.endsWith(`/${baseName}`))
      || (nodeUid && itemTarget === nodeUid)
      || (nodeCode && (itemTarget === nodeCode || String(it.id || '') === nodeCode));
  });

  if (matchedItem) {
    const rawTarget = String(matchedItem.target || matchedItem.uid || '').trim();
    const qk = prefix && rawTarget && !rawTarget.startsWith('repo:') ? `${prefix}${rawTarget}` : rawTarget;
    const annKeys = new Set([rawTarget, qk, nodeUid, prefix && nodeUid ? `${prefix}${nodeUid}` : ''].filter(Boolean));
    if (hasOpenAnnotation(annKeys)) return false;
    const dec = decisions[qk]
      || decisions[rawTarget]
      || (nodeUid ? decisions[nodeUid] : null)
      || (prefix && nodeUid ? decisions[`${prefix}${nodeUid}`] : null)
      || null;
    if (dec) {
      if (isFrontendReviewDecisionStale(dec, matchedItem)) return false;
      return String(dec.status || '').trim().toLowerCase() === 'approved';
    }
    return matchedItem.reviewScope === 'baseline';
  }

  const annKeys = new Set([nodeUid, nodePath, prefix && nodeUid ? `${prefix}${nodeUid}` : '', prefix && nodePath ? `${prefix}${nodePath}` : ''].filter(Boolean));
  if (hasOpenAnnotation(annKeys)) return false;
  const directDec = (prefix && nodeUid ? decisions[`${prefix}${nodeUid}`] : null)
    || (nodeUid ? decisions[nodeUid] : null)
    || (prefix && nodePath ? decisions[`${prefix}${nodePath}`] : null)
    || (nodePath ? decisions[nodePath] : null)
    || null;
  if (directDec) {
    return String(directDec.status || '').trim().toLowerCase() === 'approved';
  }
  if (SIGNED_OFF_STATUSES.has(status)) return true;
  if (target && !target.blocked && target.kind === 'spec' && (nodeUid === target.uid || (nodePath && nodePath === normalizeRelPath(target.path)))) {
    return true;
  }
  return false;
}

export function collectSignedOffRelatedArtifactPaths({
  target,
  snap,
  state,
  curRepoId,
  maxItems = 12,
} = {}) {
  if (!target || typeof target !== 'object') return [];
  const allNodes = Array.isArray(snap?.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap?.edges) ? snap.edges : [];
  const reviewItems = Array.isArray(snap?.reviewItems) ? snap.reviewItems : [];
  const decisions = state?.decisions && typeof state.decisions === 'object' ? state.decisions : {};
  const annotations = collectAnnotations(state);

  const allowedNodes = allNodes.filter(n => n && ALLOWED_KIND_SET.has(n.type) && !n.isMachineContract);
  const byUid = new Map();
  const byToken = new Map();
  for (const n of allowedNodes) {
    const uid = String(n.uid || '').trim();
    if (!uid) continue;
    byUid.set(uid, n);
    byToken.set(uid, uid);
    const code = String(n.code || n.id || '').trim();
    if (code) byToken.set(code, uid);
    const relPath = normalizeRelPath(n.path || '');
    if (relPath) byToken.set(relPath, uid);
  }

  const targetUid = byToken.get(String(target.uid || '').trim())
    || byToken.get(String(target.code || '').trim())
    || byToken.get(normalizeRelPath(target.path || ''))
    || String(target.uid || '').trim();

  const adj = new Map();
  const link = (a, b) => {
    if (!a || !b || a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  };
  for (const e of edges) {
    if (!e) continue;
    const u = byToken.get(String(e.from || '').trim());
    const v = byToken.get(String(e.to || '').trim());
    if (u && v) link(u, v);
  }
  for (const n of allowedNodes) {
    const uid = String(n.uid || '').trim();
    if (!uid) continue;
    for (const tok of extractNodeRelationTokens(n)) {
      const resolved = byToken.get(tok);
      if (resolved) link(uid, resolved);
    }
  }

  const relatedUids = new Set();
  if (targetUid && byUid.has(targetUid)) {
    relatedUids.add(targetUid);
    const frontier1 = [...(adj.get(targetUid) || [])];
    for (const u1 of frontier1) {
      relatedUids.add(u1);
      for (const u2 of adj.get(u1) || []) relatedUids.add(u2);
    }
  }

  const signedOff = [];
  const seenPaths = new Set();
  const pushEntry = (kind, rawPath, uid = '') => {
    const norm = normalizeRelPath(rawPath);
    if (!norm || seenPaths.has(norm)) return;
    seenPaths.add(norm);
    signedOff.push({ kind, path: norm, uid });
  };

  const targetPath = normalizeRelPath(target.path || '');
  if (targetPath && ALLOWED_KIND_SET.has(target.kind)) {
    const targetNode = byUid.get(targetUid) || {
      uid: target.uid,
      code: target.code,
      path: targetPath,
      type: target.kind,
      status: target.blocked ? 'draft' : 'approved',
    };
    if (isNodeSignedOff(targetNode, { reviewItems, decisions, annotations, curRepoId, target })) {
      pushEntry(target.kind, targetPath, targetUid);
    }
  }

  for (const kind of ALLOWED_KINDS) {
    const bucket = [...relatedUids]
      .map(uid => byUid.get(uid))
      .filter(n => n && n.type === kind)
      .sort((a, b) => normalizeRelPath(a.path).localeCompare(normalizeRelPath(b.path)));
    for (const node of bucket) {
      const nodePath = normalizeRelPath(node.path || '');
      if (!nodePath) continue;
      if (!isNodeSignedOff(node, { reviewItems, decisions, annotations, curRepoId, target })) continue;
      pushEntry(kind, nodePath, String(node.uid || ''));
      if (signedOff.length >= maxItems) return signedOff;
    }
  }
  return signedOff.slice(0, maxItems);
}

export function formatSignedOffArtifactPrefillBlock({
  target,
  snap,
  state,
  curRepoId,
  maxItems = 12,
} = {}) {
  const entries = collectSignedOffRelatedArtifactPaths({ target, snap, state, curRepoId, maxItems });
  if (entries.length === 0) return '';
  const lines = [t('orchestration.prefill_readonly_artifacts_header')];
  for (const item of entries) {
    const kindKey = KIND_I18N_KEYS[item.kind] || 'orchestration.artifact_kind_spec';
    lines.push(t('orchestration.prefill_readonly_artifact_item', {
      kind_label: t(kindKey),
      path: item.path,
    }));
  }
  return lines.join('\n');
}
