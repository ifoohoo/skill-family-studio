// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

// UI 扩展包核心常量、官方扩展包元数据、路径安全与摘要计算

import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { resolveDefaultStudioPaths } from '../runtime-store/core.mjs';

export const UI_PACKS_SCHEMA_VERSION = 'studio-ui-pack@1';
export const UI_PACKS_REGISTRY_SCHEMA = 'studio-ui-packs-registry@1';

export const ALLOWED_COMMERCIAL_SAFE_LICENSES = Object.freeze([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'PSF-2.0',
]);

export const FORBIDDEN_PACK_DEPENDENCIES = Object.freeze([
  'mermaid',
  'elkjs',
  'exceljs',
]);

export const UI_PACK_ERROR_CODES = Object.freeze({
  UI_PACK_LICENSE_FORBIDDEN: 'UI_PACK_LICENSE_FORBIDDEN',
  SYMLINK_FORBIDDEN_IN_PACK: 'SYMLINK_FORBIDDEN_IN_PACK',
  UI_PACK_PATH_VIOLATION: 'UI_PACK_PATH_VIOLATION',
  UI_PACK_BARE_SPECIFIER_FORBIDDEN: 'UI_PACK_BARE_SPECIFIER_FORBIDDEN',
  UI_PACK_DIGEST_MISMATCH: 'UI_PACK_DIGEST_MISMATCH',
  UI_PACK_NOT_FOUND: 'UI_PACK_NOT_FOUND',
  UI_PACK_INVALID_ARCHIVE: 'UI_PACK_INVALID_ARCHIVE',
});

const SAFE_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

export const OFFICIAL_UI_PACK_SPECS = Object.freeze({
  'studio-pack-code-and-diff': Object.freeze({
    packId: 'studio-pack-code-and-diff',
    version: '1.0.0',
    displayName: '代码高亮与并排 Diff 增强包',
    description: '本地自包含预构建轻量增强包（内置多语言语法高亮与逐行 Diff 对比渲染及最小 Wasm 占位校验，零外网重型二进制下载）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze(['dist/wasm/onig.wasm']),
    spdxLicenses: Object.freeze(['MIT', 'BSD-3-Clause']),
    components: Object.freeze([
      Object.freeze({ name: 'shiki', version: '4.6.0', license: 'MIT' }),
      Object.freeze({ name: 'diff2html', version: '3.5.0', license: 'MIT' }),
      Object.freeze({ name: 'diff', version: '9.0.0', license: 'BSD-3-Clause' }),
    ]),
  }),
  'studio-pack-diagram-and-math': Object.freeze({
    packId: 'studio-pack-diagram-and-math',
    version: '1.0.0',
    displayName: '关系图谱与数学公式增强包',
    description: '本地自包含预构建轻量增强包（内置有向拓扑矢量图与离线公式排版渲染及最小 WOFF2 字体校验，零外网重型二进制下载）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze(['dist/fonts/KaTeX_Main-Regular.woff2']),
    spdxLicenses: Object.freeze(['MIT']),
    components: Object.freeze([
      Object.freeze({ name: '@dagrejs/dagre', version: '3.1.4', license: 'MIT' }),
      Object.freeze({ name: 'cytoscape', version: '3.35.0', license: 'MIT' }),
      Object.freeze({ name: 'katex', version: '0.19.1', license: 'MIT' }),
    ]),
  }),
  'studio-pack-data-workbench': Object.freeze({
    packId: 'studio-pack-data-workbench',
    version: '1.0.0',
    displayName: '百万格流式数据与虚拟网格增强包',
    description: '本地自包含预构建轻量增强包（配合后端 64 KiB 流式分页提供宽表浏览、末行跳转与列检索，无外部重型二进制）。',
    entry: 'dist/index.mjs',
    styles: Object.freeze(['dist/style.css']),
    assets: Object.freeze([]),
    spdxLicenses: Object.freeze(['MIT']),
    components: Object.freeze([
      Object.freeze({ name: 'ag-grid-community', version: '36.3.0', license: 'MIT' }),
    ]),
  }),
});

export function makePackError(code, message, statusCode = 422, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

export function assertSafePackSegment(raw, label = 'packId') {
  const clean = String(raw ?? '').trim();
  if (!SAFE_ID_RE.test(clean) || clean === '.' || clean === '..' || clean.includes('..')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_PATH_VIOLATION,
      `非法的扩展包 ${label} 标识：${clean}`,
      400,
    );
  }
  return clean;
}

export function resolveUiPacksBaseDir({ homeDir = null, uiPacksBaseDir = null, runtimeBaseDir = null } = {}) {
  if (uiPacksBaseDir) {
    const abs = resolve(String(uiPacksBaseDir));
    return { baseBoundary: dirname(abs), uiPacksDir: abs };
  }
  if (homeDir) {
    const paths = resolveDefaultStudioPaths({ homeDir });
    return { baseBoundary: paths.homeDir, uiPacksDir: join(paths.runtimeRootDir, 'ui-packs') };
  }
  if (runtimeBaseDir) {
    const rt = resolve(String(runtimeBaseDir));
    return { baseBoundary: rt, uiPacksDir: join(rt, 'ui-packs') };
  }
  const paths = resolveDefaultStudioPaths({ homeDir: homedir() });
  return { baseBoundary: paths.homeDir, uiPacksDir: join(paths.runtimeRootDir, 'ui-packs') };
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function normalizeSha256Hex(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return s.startsWith('sha256:') ? s.slice(7) : s;
}

export function computeUiPackDigest(manifest, files = manifest?.files) {
  const normalizedFiles = (files || [])
    .map(f => ({
      path: String(f.path || ''),
      bytes: Number(f.bytes) || 0,
      sha256: normalizeSha256Hex(f.sha256),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const canonical = {
    schemaVersion: String(manifest?.schemaVersion || UI_PACKS_SCHEMA_VERSION),
    packId: String(manifest?.packId || ''),
    version: String(manifest?.version || ''),
    entry: String(manifest?.entry || ''),
    styles: Array.isArray(manifest?.styles) ? [...manifest.styles].sort() : [],
    assets: Array.isArray(manifest?.assets) ? [...manifest.assets].sort() : [],
    spdxLicenses: Array.isArray(manifest?.spdxLicenses) ? [...manifest.spdxLicenses] : [],
    sbom: manifest?.sbom || null,
    files: normalizedFiles,
  };
  return `sha256:${sha256Hex(Buffer.from(JSON.stringify(canonical), 'utf8'))}`;
}
