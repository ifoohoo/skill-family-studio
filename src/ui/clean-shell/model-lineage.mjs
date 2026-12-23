// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 浏览器端只读模型谱系推断镜像：与 execution-driver inferModelLineage 保持算法逐条一致，供作者声明前置冲突校验使用。

const SUB_LINEAGE_ENABLED_FAMILIES = new Set(['gemini', 'openai']);

export function inferModelFamily(hostId, modelId) {
  const lower = String(modelId || '').trim().toLowerCase();
  if (lower && lower !== 'unknown' && lower !== 'none' && lower !== 'auto' && lower !== 'default') {
    if (lower.includes('deepseek')) return 'deepseek';
    if (lower.includes('kimi') || lower.includes('moonshot') || /(?:^|\/)k[23][\d._-]/.test(lower)) return 'kimi';
    if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('haiku')) return 'claude';
    if (lower.includes('gpt-') || lower.includes('codex') || /(?:^|\/)o[134](?:$|[-_])/.test(lower) || lower.includes('openai')) return 'openai';
    if (lower.includes('gemini')) return 'gemini';
    if (lower.includes('qwen')) return 'qwen';
  }
  if (hostId === 'deepseek-harness') return 'deepseek';
  if (hostId === 'kimi-code') return 'kimi';
  return null;
}

function stripSnapshotAndChannelSuffixes(value) {
  let current = value;
  while (true) {
    const next = current
      .replace(/-\d{4}-\d{2}-\d{2}(?=$|-)/g, '')
      .replace(/-\d{2}-\d{2}(?=$|-)/g, '')
      .replace(/-202\d{5}(?=$|-)/g, '')
      .replace(/-(?:preview|exp|experimental|latest|beta)(?=$|-)/g, '')
      .replace(/-\d{3}$/, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (next === current) return current;
    current = next;
  }
}

export function inferModelLineage(hostId, modelId) {
  const rawLower = String(modelId || '').trim().toLowerCase();
  if (!rawLower || rawLower === 'unknown' || rawLower === 'none' || rawLower === 'auto' || rawLower === 'default') {
    if (hostId === 'deepseek-harness') return 'deepseek';
    if (hostId === 'kimi-code') return 'kimi';
    return null;
  }
  const lastSlash = rawLower.lastIndexOf('/');
  const strippedPrefix = lastSlash >= 0 ? rawLower.slice(lastSlash + 1) : rawLower;
  const normalized = strippedPrefix
    .replace(/\s*\(\s*([^()]+?)\s*\)/g, '-$1')
    .replace(/[@:]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cleaned = stripSnapshotAndChannelSuffixes(normalized);

  const family = inferModelFamily(null, cleaned) || inferModelFamily(hostId, rawLower);
  if (family === 'deepseek' || family === 'kimi' || family === 'claude' || family === 'qwen') {
    return family;
  }
  if (family === 'gemini') {
    let geminiClean = cleaned;
    while (true) {
      const next = geminiClean
        .replace(/-(?:thinking|low|medium|high|xhigh|max|minimal)$/, '')
        .replace(/-\d{3}$/, '')
        .replace(/-+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (next === geminiClean) break;
      geminiClean = next;
    }
    if (/^gemini-[a-z0-9.]+(?:-[a-z0-9.]+)*$/.test(geminiClean)) {
      return `gemini:${geminiClean}`;
    }
    return 'gemini';
  }
  if (family === 'openai' || /^(?:gpt-|codex-|o[134](?:$|[-_]))/.test(cleaned)) {
    if (/^(?:gpt-[a-z0-9.+-]+|codex-[a-z0-9.+-]+|o[134](?:-[a-z0-9.+-]+)?)$/.test(cleaned)) {
      return `openai:${cleaned}`;
    }
    return 'openai';
  }
  return null;
}

function splitModelLineage(lineage) {
  const idx = lineage.indexOf(':');
  if (idx < 0) return [lineage, ''];
  return [lineage.slice(0, idx), lineage.slice(idx + 1)];
}

export function isHeterogeneousModelLineage(reviewerLineage, authorLineages) {
  const rev = typeof reviewerLineage === 'string' ? reviewerLineage.trim().toLowerCase() : '';
  if (!rev || rev === 'unknown' || rev === 'none') return false;
  const [revBase, revSub] = splitModelLineage(rev);
  if (!revBase || revBase === 'unknown' || revBase === 'none') return false;

  const list = Array.isArray(authorLineages)
    ? authorLineages
    : (authorLineages instanceof Set ? [...authorLineages] : (authorLineages ? [authorLineages] : []));
  const normalizedAuthors = list
    .map(f => (typeof f === 'string' ? f.trim().toLowerCase() : ''))
    .filter(f => {
      if (!f || f === 'unknown' || f === 'none') return false;
      const [base] = splitModelLineage(f);
      return Boolean(base) && base !== 'unknown' && base !== 'none';
    });
  if (normalizedAuthors.length === 0) return false;

  return normalizedAuthors.every(auth => {
    const [authBase, authSub] = splitModelLineage(auth);
    if (revBase !== authBase) return true;
    if (SUB_LINEAGE_ENABLED_FAMILIES.has(revBase)) {
      return Boolean(revSub && authSub && revSub !== authSub);
    }
    return false;
  });
}
