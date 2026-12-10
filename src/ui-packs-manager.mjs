// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

export {
  UI_PACKS_SCHEMA_VERSION,
  UI_PACKS_REGISTRY_SCHEMA,
  ALLOWED_COMMERCIAL_SAFE_LICENSES,
  FORBIDDEN_PACK_DEPENDENCIES,
  UI_PACK_ERROR_CODES,
  OFFICIAL_UI_PACK_SPECS,
  resolveUiPacksBaseDir,
  computeUiPackDigest,
} from './ui-packs-manager/core.mjs';

export {
  evaluateSpdxExpression,
  validatePackLicenseAndDependencies,
  buildUstarTarGz,
  parseUstarTarGz,
} from './ui-packs-manager/license-and-archive.mjs';

export {
  assertZeroBareSpecifiers,
} from './ui-packs-manager/bare-specifier-lex.mjs';

export {
  buildOfficialUiPackArchive,
} from './ui-packs-manager/official-bundles.mjs';

export {
  listUiPacks,
  installUiPack,
  verifyUiPack,
  removeUiPack,
} from './ui-packs-manager/registry-lifecycle.mjs';
