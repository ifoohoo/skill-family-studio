// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU009
// @feature STU022
// @scenario S-027
// 前后端共享的唯一项目画像显示名字典（零 Node 依赖，供顶栏徽章、画像卡片与后端摘要统一消费）

export const CANONICAL_PROFILE_SPEC_LABELS = Object.freeze({
  'skill-family:L1': '轻量单技能工程',
  'skill-family:L2': '完整技能族工程',
  'software-engineering:web': '通用 Web 工程',
  'software-engineering:cli': '命令行与工具库工程',
  'software-engineering:api': '后端服务与接口工程',
  'software-engineering:desktop': '桌面客户端工程',
  'portfolio-governance:standard': '多仓组合治理',
});

export function humanizeCanonicalProfileSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return '通用工程';
  if (CANONICAL_PROFILE_SPEC_LABELS[raw]) return CANONICAL_PROFILE_SPEC_LABELS[raw];
  const lower = raw.toLowerCase();
  if (lower.startsWith('skill-family:')) {
    return lower.endsWith(':l1') ? '轻量单技能工程' : '完整技能族工程';
  }
  if (lower.startsWith('software-engineering:')) {
    if (lower.endsWith(':web')) return '通用 Web 工程';
    if (lower.endsWith(':cli')) return '命令行与工具库工程';
    if (lower.endsWith(':api')) return '后端服务与接口工程';
    if (lower.endsWith(':desktop')) return '桌面客户端工程';
    return '通用软件工程';
  }
  if (lower.startsWith('portfolio-governance:')) return '多仓组合治理';
  const [packId, tier] = raw.split(':');
  return tier && tier !== 'standard' ? `${packId} (${tier})` : packId;
}

export function humanizeCanonicalProfileSpecList(specs = []) {
  const list = Array.isArray(specs)
    ? specs.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  if (list.length === 0) return '通用工程';
  const hasSkill = list.some(s => s.startsWith('skill-family:'));
  const hasWeb = list.some(s => s === 'software-engineering:web');
  const hasCli = list.some(s => s === 'software-engineering:cli');
  const hasOtherSw = list.some(s => s.startsWith('software-engineering:') && s !== 'software-engineering:web' && s !== 'software-engineering:cli');
  if (list.length === 1) return humanizeCanonicalProfileSpec(list[0]);
  if (hasSkill && hasWeb && !hasOtherSw) return '技能族 + Web 混合工程';
  if (hasSkill && hasCli && !hasWeb && !hasOtherSw) return '技能族 + 命令行混合工程';
  const labels = [...new Set(list.map(humanizeCanonicalProfileSpec))];
  return labels.join(' + ');
}

export function deriveCanonicalProfileRoleLabel(profileContext = null, fallbackLabel = '') {
  const specs = Array.isArray(profileContext?.declaredSpecs)
    ? profileContext.declaredSpecs.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  if (specs.length > 0) {
    return humanizeCanonicalProfileSpecList(specs);
  }
  if (profileContext?.exitGatePolicy === 'unconfigured') return '未初始化目录';
  if (profileContext?.exitGatePolicy === 'profile-config-invalid') return '画像配置异常';
  if (profileContext?.hasSkillFamilyPack) return '完整技能族工程';
  return String(fallbackLabel || '通用工程').trim() || '通用工程';
}
