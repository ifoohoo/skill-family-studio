// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-031
// @spec SPEC-STUDIO-P0P1-DOGFOOD-REMEDIATION-20261222
// 兼容薄转发：Foundation 文件登记共享模块已下沉至 src/foundation-relock.mjs。

export {
  isPathCoveredByFileRegistry,
  syncFoundationRelockForExplicitFiles,
} from '../foundation-relock.mjs';
