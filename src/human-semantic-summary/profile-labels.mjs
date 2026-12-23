// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @feature STU009
// @feature STU022
// @scenario S-027
// 前后端共享的唯一项目画像显示名字典（零 Node 依赖，供顶栏徽章、画像卡片与后端摘要统一消费）

import { createTranslator, getLocale } from '../i18n.mjs';

function translatorFor(locale) {
  return createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale()));
}

const PROFILE_SPEC_LABEL_I18N = Object.freeze({
  'skill-family:L1': 'semantics.skill_sem_profile_labels',
  'skill-family:L2': 'semantics.skill_family',
  'software-engineering:web': 'semantics.web',
  'software-engineering:cli': 'semantics.command_row_tool',
  'software-engineering:api': 'semantics.backend_api_sem_profile_labels',
  'software-engineering:desktop': 'semantics.text_sem_profile_labels',
  'portfolio-governance:standard': 'semantics.multi_repo_governance',
});

const defaultT = createTranslator('zh-CN').t;

export const CANONICAL_PROFILE_SPEC_LABELS = Object.freeze(
  Object.fromEntries(
    Object.entries(PROFILE_SPEC_LABEL_I18N).map(([spec, key]) => [spec, defaultT(key)]),
  ),
);

export function humanizeCanonicalProfileSpec(spec, locale = null) {
  const t = translatorFor(locale).t;
  const raw = String(spec || '').trim();
  if (!raw) return t('semantics.text');
  if (PROFILE_SPEC_LABEL_I18N[raw]) return t(PROFILE_SPEC_LABEL_I18N[raw]);
  const lower = raw.toLowerCase();
  if (lower.startsWith('skill-family:')) {
    return lower.endsWith(':l1') ? t('semantics.skill_sem_profile_labels') : t('semantics.skill_family');
  }
  if (lower.startsWith('software-engineering:')) {
    if (lower.endsWith(':web')) return t('semantics.web');
    if (lower.endsWith(':cli')) return t('semantics.command_row_tool');
    if (lower.endsWith(':api')) return t('semantics.backend_api_sem_profile_labels');
    if (lower.endsWith(':desktop')) return t('semantics.text_sem_profile_labels');
    return t('semantics.text_sem_profile_labels_2');
  }
  if (lower.startsWith('portfolio-governance:')) return t('semantics.multi_repo_governance');
  const [packId, tier] = raw.split(':');
  return tier && tier !== 'standard' ? `${packId} (${tier})` : packId;
}

export function humanizeCanonicalProfileSpecList(specs = [], locale = null) {
  const t = translatorFor(locale).t;
  const list = Array.isArray(specs)
    ? specs.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  if (list.length === 0) return t('semantics.text');
  const hasSkill = list.some(s => s.startsWith('skill-family:'));
  const hasWeb = list.some(s => s === 'software-engineering:web');
  const hasCli = list.some(s => s === 'software-engineering:cli');
  const hasOtherSw = list.some(s => s.startsWith('software-engineering:') && s !== 'software-engineering:web' && s !== 'software-engineering:cli');
  if (list.length === 1) return humanizeCanonicalProfileSpec(list[0], locale);
  if (hasSkill && hasWeb && !hasOtherSw) return t('semantics.skill_family_web');
  if (hasSkill && hasCli && !hasWeb && !hasOtherSw) return t('semantics.skill_family_command_row');
  const labels = [...new Set(list.map(s => humanizeCanonicalProfileSpec(s, locale)))];
  return labels.join(' + ');
}

export function deriveCanonicalProfileRoleLabel(profileContext = null, fallbackLabel = '', locale = null) {
  const t = translatorFor(locale).t;
  const specs = Array.isArray(profileContext?.declaredSpecs)
    ? profileContext.declaredSpecs.map(s => String(s || '').trim()).filter(Boolean)
    : [];
  if (specs.length > 0) {
    return humanizeCanonicalProfileSpecList(specs, locale);
  }
  if (profileContext?.exitGatePolicy === 'unconfigured') return t('semantics.uninitialized_dir');
  if (profileContext?.exitGatePolicy === 'profile-config-invalid') return t('semantics.profile_config_error');
  if (profileContext?.hasSkillFamilyPack) return t('semantics.skill_family');
  return String(fallbackLabel || t('semantics.text')).trim() || t('semantics.text');
}
