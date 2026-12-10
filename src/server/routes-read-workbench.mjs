// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027
// 工作台只读路由门面：按顺序分发核心工作台、会话流与手册资源子模块。

import { handleReadWorkbenchCoreRoutes } from './routes-read-workbench-core.mjs';
import { handleReadWorkbenchSessionRoutes } from './routes-read-workbench-sessions.mjs';
import { handleReadWorkbenchAssetRoutes } from './routes-read-workbench-assets.mjs';

export async function handleReadWorkbenchRoutes(ctx, req, res, url, pathname, reqMethod) {
  if (await handleReadWorkbenchCoreRoutes(ctx, req, res, url, pathname, reqMethod)) return true;
  if (await handleReadWorkbenchSessionRoutes(ctx, req, res, url, pathname, reqMethod)) return true;
  if (await handleReadWorkbenchAssetRoutes(ctx, req, res, url, pathname, reqMethod)) return true;
  return false;
}
