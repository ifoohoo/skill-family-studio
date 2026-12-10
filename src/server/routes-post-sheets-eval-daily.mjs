// @requirement REQ-STUDIO-016
// @feature STU014
// @feature STU015
// @feature STU019
// @scenario S-019
// @scenario S-020
// @scenario S-024

/**
 * 工作簿防泄密/盲测题库与日常核验/扩展包/接力路由薄门面（保行为重导出）。
 */

import { handlePostDailyWorkbenchRoutes } from './routes-post-daily-workbench.mjs';
import { handlePostSheetsEvalRoutes } from './routes-post-sheets-eval.mjs';

export async function handlePostSheetsEvalDailyRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (await handlePostSheetsEvalRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return true;
  if (await handlePostDailyWorkbenchRoutes(ctx, mut, req, res, url, pathname, reqMethod)) return true;
  return false;
}
