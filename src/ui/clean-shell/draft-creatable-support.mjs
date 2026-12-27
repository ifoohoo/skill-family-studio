// @requirement REQ-STUDIO-046
// @spec SPEC-STUDIO-20261227-3
// W3.6 草案类型与仓库 creatableTypes 对齐辅助：解析声明类型、兜底制品与未声明类型检测。

import { t } from '../../i18n.mjs';

export function normalizeCreatableTypes(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item) continue;
    const typeRaw = typeof item === 'string' ? item : item.type;
    const type = String(typeRaw ?? '').trim();
    if (!type || seen.has(type)) continue;
    seen.add(type);
    const displayName = typeof item === 'object'
      ? String(item.displayName || item.label || item.name || type).trim()
      : type;
    out.push({ ...(typeof item === 'object' ? item : {}), type, displayName: displayName || type });
  }
  return out;
}

export function resolveCreatableTypesFromContext(context) {
  if (!context) return [];
  if (Array.isArray(context)) return normalizeCreatableTypes(context);
  const raw = context.creatableTypes
    || context.artifactMeta?.creatableTypes
    || context.snap?.artifactMeta?.creatableTypes
    || [];
  return normalizeCreatableTypes(raw);
}

export function pickDefaultCreateType(supported, preferred = 'requirement') {
  if (!Array.isArray(supported) || supported.length === 0) return preferred;
  if (supported.some(item => item.type === preferred)) return preferred;
  return supported[0].type;
}

export function collectUnsupportedCreateTypes(artifacts, supported) {
  if (!Array.isArray(supported) || supported.length === 0) return [];
  const supportedSet = new Set(supported.map(item => String(item?.type || '').trim()).filter(Boolean));
  const out = [];
  for (const art of Array.isArray(artifacts) ? artifacts : []) {
    if (!art || typeof art !== 'object') continue;
    const action = String(art.action || 'create').trim().toLowerCase();
    if (action !== 'create') continue;
    const type = String(art.type || '').trim();
    if (type && !supportedSet.has(type) && !out.includes(type)) out.push(type);
  }
  return out;
}

export function formatSupportedTypeLabels(supported) {
  return (Array.isArray(supported) ? supported : [])
    .map(item => (item.displayName && item.displayName !== item.type ? `${item.displayName} (${item.type})` : item.type))
    .filter(Boolean)
    .join(', ');
}

export function buildFallbackDraftArtifacts(cleanTitle, promptText, supported) {
  const declared = Array.isArray(supported) && supported.length > 0;
  const supportedSet = new Set((Array.isArray(supported) ? supported : []).map(item => item.type));
  const standardWanted = ['requirement', 'feature', 'scenario'];
  let wanted = standardWanted.filter(type => supportedSet.has(type));
  if (!declared) wanted = [...standardWanted];
  else if (wanted.length === 0) wanted = [supported[0].type];
  const artifacts = [];
  let idx = 0;
  let reqAlias = null;
  let featAlias = null;
  if (wanted.includes('requirement')) {
    reqAlias = `$${idx}`;
    artifacts.push({
      alias: reqAlias, type: 'requirement', title: cleanTitle, status: 'active',
      summary: String(promptText || cleanTitle).trim().slice(0, 400),
      content: String(promptText || cleanTitle).trim(),
      acceptanceCriteria: [t('dialogue.cleantitle_complete_verify_measured_pass', { clean_title: cleanTitle })],
      links: {},
    });
    idx += 1;
  }
  if (wanted.includes('feature')) {
    featAlias = `$${idx}`;
    artifacts.push({
      alias: featAlias, type: 'feature', title: t('dialogue.cleantitle_implementation', { clean_title: cleanTitle }),
      status: 'active', summary: t('dialogue.implementation'),
      content: t('dialogue.x_1_requirement_complete_implementation_n2_error_change_count_auto_verify'),
      links: reqAlias ? { requirements: [reqAlias] } : {},
    });
    idx += 1;
  }
  if (wanted.includes('scenario')) {
    const links = {};
    if (reqAlias) links.requirements = [reqAlias];
    if (featAlias) links.features = [featAlias];
    artifacts.push({
      alias: `$${idx}`, type: 'scenario', title: t('dialogue.cleantitle_flow_error_acceptance', { clean_title: cleanTitle }),
      status: 'active', content: t('dialogue.cleantitle_action_verify_intercept', { clean_title: cleanTitle }),
      acceptanceCriteria: [t('dialogue.flow_complete_pass'), t('dialogue.restricted_item_count_error')],
      links,
    });
    idx += 1;
  }
  if (idx === 0) {
    const fallbackType = String(wanted[0] || supported?.[0]?.type || 'requirement');
    artifacts.push({
      alias: '$0', type: fallbackType, title: cleanTitle, status: 'active',
      summary: String(promptText || cleanTitle).trim().slice(0, 400),
      content: String(promptText || cleanTitle).trim(),
      acceptanceCriteria: [t('dialogue.cleantitle_complete_verify_measured_pass', { clean_title: cleanTitle })],
      links: {},
    });
  }
  return artifacts;
}
