// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

// 单一权威共享脱敏核心薄再导出：严禁保留散落白名单或规则副本。

import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const localRedactionCorePath = fileURLToPath(new URL('../../../execution-driver/src/redaction-core.mjs', import.meta.url));
const sharedRedactionCore = existsSync(localRedactionCorePath)
  ? await import(pathToFileURL(localRedactionCorePath).href)
  : await import('skill-family-execution-driver');

export const {
  IDENTIFIER_EXEMPTION_POLICY,
  computeShannonEntropy,
  isExemptArtifactIdAssignment,
  isExemptSourceIdentifierAssignment,
} = sharedRedactionCore;
