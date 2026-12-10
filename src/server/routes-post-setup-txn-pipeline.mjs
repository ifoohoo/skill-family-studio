// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU018
// @feature STU022
// @scenario S-023
// @scenario S-027

/**
 * 引导安装、修订事务及测试/探索/澄清/流水线路由薄门面（保行为重导出）。
 */

import { handlePostPipelineRoutes } from './routes-post-pipeline.mjs';
import { handlePostSetupTxnRoutes } from './routes-post-setup-txn.mjs';

export async function handlePostSetupTxnPipelineRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (await handlePostSetupTxnRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return true;
  if (await handlePostPipelineRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return true;
  return false;
}
