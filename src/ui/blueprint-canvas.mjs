// @feature STU004
// @feature STU005

/**
 * Studio 多会话编排蓝图画布与契约受限编辑器（Wave 4D-3 / M2-1）：
 * 薄门面入口，重导出子模块全部公开能力并保留零 innerHTML 契约。
 */

import { renderBlueprintCanvasSubView as _renderBlueprintCanvasSubView } from './blueprint-canvas/render.mjs';
import {
  computeBlueprintDigestSync as _computeBlueprintDigestSync,
  computeSha256HexSync as _computeSha256HexSync,
  validateBlueprintCanvasDraft as _validateBlueprintCanvasDraft,
} from './blueprint-canvas/validation.mjs';

export { BLUEPRINT_ENUMS, CANVAS_STARTER_PRESETS } from './blueprint-canvas/presets.mjs';

export function computeSha256HexSync(text) {
  return _computeSha256HexSync(text);
}

export function computeBlueprintDigestSync(blueprint) {
  return _computeBlueprintDigestSync(blueprint);
}

export function validateBlueprintCanvasDraft(bp) {
  return _validateBlueprintCanvasDraft(bp);
}

export function renderBlueprintCanvasSubView(doc, state, opts = {}) {
  return _renderBlueprintCanvasSubView(doc, state, opts);
}
