// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 确定性远端非 Node 测试脚本绑定：显式 JUnit 映射优先，其次 @e2e/@spec/@requirement 注解，绝不猜测文件名。

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isInsideBase } from './shared.mjs';

export const REMOTE_ONLY_LABEL = '仅远端执行';
export const AMBIGUOUS_BINDING_LABEL = '绑定不唯一';

const ARTIFACT_TARGET_RE = /^(?:E2E|SPEC|REQ|TC|S|US|DEC|DES|FEAT|SCEN|SCN|PRD|ADR|IDEA|VER|CHG)-[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const ANNOTATION_RE = /@(e2e|spec|requirement)\b\s*[:：]?\s*([^\r\n]*)/gi;

export function isRemoteNonNodeTestFile({ path = '', runtimeKind = '' } = {}) {
  if (runtimeKind === 'node') return false;
  if (runtimeKind && runtimeKind !== 'node') return true;
  return /\.(?:py|rb|java|go|rs|php|pl|sh)$/i.test(String(path || ''));
}

/**
 * 解析源码注释/测试头部的显式 e2e、spec、requirement 注解。
 */
export function parseSourceAnnotationTargets(content = '') {
  const targets = [];
  const seen = new Set();
  const src = String(content ?? '');
  for (const line of src.split(/\r?\n/)) {
    ANNOTATION_RE.lastIndex = 0;
    let match;
    while ((match = ANNOTATION_RE.exec(line)) !== null) {
      const kind = String(match[1] || '').toLowerCase();
      const rest = String(match[2] || '').split(/@(?:e2e|spec|requirement)\b/i)[0];
      for (const rawToken of rest.split(/[\s,;:：()（）【】\[\]]+/)) {
        const token = rawToken.trim().toUpperCase();
        if (!token || !ARTIFACT_TARGET_RE.test(token)) continue;
        const key = `${kind}:${token}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ kind, id: token, source: 'annotation' });
      }
    }
  }
  return targets;
}

export function parseExplicitTargetList(list = []) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(list) ? list : [list])) {
    for (const piece of String(raw ?? '').split(/[\s,;]+/)) {
      const token = piece.trim().toUpperCase();
      if (!token || !ARTIFACT_TARGET_RE.test(token)) continue;
      if (seen.has(token)) continue;
      seen.add(token);
      out.push({ kind: inferTargetKind(token), id: token, source: 'junit' });
    }
  }
  return out;
}

function inferTargetKind(id) {
  const upper = String(id || '').toUpperCase();
  if (upper.startsWith('REQ-') || upper.startsWith('US-')) return 'requirement';
  if (upper.startsWith('SPEC-') || upper.startsWith('DES-')) return 'spec';
  if (upper.startsWith('E2E-') || upper.startsWith('TC-') || upper.startsWith('S-')) return 'e2e';
  return 'target';
}

function lookupExplicitMapping(explicitMappings, path) {
  if (!explicitMappings || typeof explicitMappings !== 'object') return [];
  const clean = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const direct = explicitMappings[clean] ?? explicitMappings[path];
  if (direct) return Array.isArray(direct) ? direct : [direct];
  for (const [k, v] of Object.entries(explicitMappings)) {
    const normKey = String(k || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (normKey === clean) return Array.isArray(v) ? v : [v];
  }
  return [];
}

/**
 * 解析单个远端非 Node 脚本的确定性绑定结果。
 * 显式 JUnit 映射优先；目标必须唯一；无映射或冲突一律标“绑定不唯一”且禁止远端触发，绝不做模糊文件名猜测。
 */
export function resolveRemoteNonNodeBinding({
  path = '',
  runtimeKind = '',
  content = '',
  annotationText = null,
  explicitMappings = null,
} = {}) {
  const nonNode = isRemoteNonNodeTestFile({ path, runtimeKind });
  if (!nonNode) {
    return {
      remoteOnly: false,
      remoteExecutionOnly: false,
      localExecutionAllowed: true,
      remoteTriggerAllowed: false,
      executionMode: 'local',
      bindingStatus: 'not_applicable',
      bindingLabel: null,
      bindingSource: null,
      bindingReason: 'node_local_test',
      boundTarget: null,
      boundTargets: [],
    };
  }
  const explicitRaw = lookupExplicitMapping(explicitMappings, path);
  let targets = [];
  let bindingSource = null;
  if (explicitRaw.length > 0) {
    targets = parseExplicitTargetList(explicitRaw);
    bindingSource = 'junit_explicit_mapping';
  } else {
    targets = parseSourceAnnotationTargets(annotationText ?? content);
    if (targets.length > 0) bindingSource = 'source_annotation';
  }
  const uniqueTargets = [];
  const seen = new Set();
  for (const t of targets) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    uniqueTargets.push(t);
  }
  const unique = uniqueTargets.length === 1;
  const target = unique ? uniqueTargets[0] : null;
  const bindingStatus = unique ? 'unique' : 'ambiguous';
  const bindingReason = unique
    ? bindingSource
    : (uniqueTargets.length === 0 ? 'no_mapping' : 'conflicting_targets');
  const bindingLabel = unique ? REMOTE_ONLY_LABEL : AMBIGUOUS_BINDING_LABEL;
  const result = {
    remoteOnly: true,
    remoteExecutionOnly: true,
    localExecutionAllowed: false,
    remoteTriggerAllowed: unique,
    executionMode: 'remote_only',
    bindingStatus,
    bindingLabel,
    label: bindingLabel,
    bindingSource,
    bindingReason,
    boundTarget: target ? { kind: target.kind, id: target.id } : null,
    boundTargets: unique ? [target.id] : [],
    bindingCandidates: unique ? [target.id] : uniqueTargets.map(t => t.id),
  };
  return { ...result, remoteBinding: result };
}

async function readContainedText(repoReal, relPath) {
  try {
    const abs = join(String(repoReal), relPath);
    const st = await lstat(abs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024) return '';
    const real = await import('node:fs/promises').then(m => m.realpath(abs)).catch(() => abs);
    if (!isInsideBase(String(repoReal), real)) return '';
    return await readFile(real, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 为仓库内所有远端非 Node 测试脚本附加确定性绑定字段，并把唯一绑定的脚本关联到对应 E2E/用例卡片。
 */
export async function applyRemoteNonNodeBindings({
  repoReal,
  testFiles = [],
  explicitMappings = {},
} = {}) {
  const list = Array.isArray(testFiles) ? testFiles : [];
  const boundScripts = [];
  for (const file of list) {
    if (!file || typeof file !== 'object') continue;
    if (!isRemoteNonNodeTestFile({ path: file.path, runtimeKind: file.runtimeKind })) {
      const local = resolveRemoteNonNodeBinding({ path: file.path, runtimeKind: file.runtimeKind || 'node' });
      Object.assign(file, local);
      continue;
    }
    const content = await readContainedText(repoReal, file.path);
    const binding = resolveRemoteNonNodeBinding({
      path: file.path,
      runtimeKind: file.runtimeKind || 'python',
      content,
      explicitMappings,
    });
    Object.assign(file, binding);
    if (binding.bindingStatus === 'unique' && binding.boundTarget) {
      boundScripts.push({ path: file.path, target: binding.boundTarget, source: binding.bindingSource });
    }
  }
  return { testFiles: list, boundScripts };
}

export function attachBoundScriptsToE2eSpecs({ e2eSpecs = [], boundScripts = [] } = {}) {
  const specs = Array.isArray(e2eSpecs) ? e2eSpecs : [];
  const scripts = Array.isArray(boundScripts) ? boundScripts : [];
  for (const spec of specs) {
    if (!spec || !Array.isArray(spec.cases)) continue;
    const specIds = new Set([
      String(spec.specId || '').toUpperCase(),
      String(spec.fileName || '').replace(/\.md$/i, '').toUpperCase(),
    ].filter(Boolean));
    const specBound = scripts.filter(s => {
      const targetId = String(s.target?.id || '').toUpperCase();
      return Boolean(targetId) && specIds.has(targetId);
    });
    spec.linkedRemoteScripts = [...new Set(specBound.map(s => s.path))].sort((a, b) => a.localeCompare(b));
    for (const c of spec.cases) {
      const caseIds = new Set([
        String(c.id || '').toUpperCase(),
        String(c.uid || '').toUpperCase(),
      ].filter(Boolean));
      const matched = scripts.filter(s => {
        const targetId = String(s.target?.id || '').toUpperCase();
        return caseIds.has(targetId) || specIds.has(targetId);
      });
      c.linkedTestFiles = [...new Set([
        ...(Array.isArray(c.linkedTestFiles) ? c.linkedTestFiles : []),
        ...matched.map(s => s.path),
      ])].sort((a, b) => a.localeCompare(b));
      c.linkedRemoteTestFiles = [...new Set(matched.map(s => s.path))].sort((a, b) => a.localeCompare(b));
      c.coverageLinkKind = c.linkedTestFiles.length > 0 ? (c.coverageLinkKind === 'unlinked' ? 'direct' : c.coverageLinkKind) : (c.coverageLinkKind || 'unlinked');
    }
  }
  return specs;
}
