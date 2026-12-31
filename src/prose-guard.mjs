// @requirement REQ-STUDIO-047
// @design design-execution-driver-and-lifecycle-v2
// @spec SPEC-STUDIO-20261228-1
// prose-guard 门面：统一导出有界语域规范卡读取、阶段①/②注入助手与内置零依赖散文检查核。
export {
  MAX_REGISTER_CARD_BYTES,
  REGISTER_CARD_FENCE_LANGUAGE,
  STAGE1_MAX_REGISTER_CARDS,
  buildStage1RegisterCardSections,
  buildStage2RegisterCardSections,
  normalizeCanonicalGenre,
  readBoundedRegisterCard,
  resolveTargetGenresForSnapshots,
  resolveTargetGenresForStage1,
} from './prose-guard/register-card-reader.mjs';
export {
  BASELINE_GENRE_REGISTER_TYPES,
  STYLE_CARD_MAX_CJK,
  countCjkChars,
  validateGenreRegisterCard,
} from './prose-guard/vendored/lib/chinese-readability.mjs';
export {
  checkMarkdownDocument,
  runProseCheck,
} from './prose-guard/vendored/check-artifact-prose.mjs';
