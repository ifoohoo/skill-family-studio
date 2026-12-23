// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU020
// @feature STU022
// @scenario S-025
// @scenario S-027
// 本地项目目录导入：提供工作台内可操作的文件夹浏览器，避免让首次使用者手工抄写绝对路径。

import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { sendJson } from './http-security.mjs';

const MAX_DIRECTORY_ENTRIES = 500;

export async function listLocalDirectories(requestedPath, { fallbackPath }) {
  const raw = typeof requestedPath === 'string' && requestedPath.trim() ? requestedPath.trim() : fallbackPath;
  let current;
  try {
    current = await realpath(resolve(String(raw || '')));
  } catch {
    return { ok: false, code: 'DIRECTORY_NOT_FOUND', i18nKey: 'server.error.routes_post_repo_picker_1', i18nParams: {  }, error: '该文件夹不存在或当前无法读取，请返回上一级重新选择。' };
  }
  let st;
  try {
    st = await stat(current);
  } catch {
    return { ok: false, code: 'DIRECTORY_NOT_FOUND', i18nKey: 'server.error.routes_post_repo_picker_1', i18nParams: {  }, error: '该文件夹不存在或当前无法读取，请返回上一级重新选择。' };
  }
  if (!st.isDirectory()) {
    return { ok: false, code: 'NOT_A_DIRECTORY', i18nKey: 'server.error.routes_post_repo_picker_2', i18nParams: {  }, error: '填写的路径不是文件夹，请选择一个文件夹。' };
  }
  let entries = [];
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch {
    return { ok: false, code: 'DIRECTORY_NOT_READABLE', i18nKey: 'server.error.routes_post_repo_picker_3', i18nParams: {  }, error: '该文件夹当前无法读取，请检查访问权限或选择其他位置。' };
  }
  const dirs = entries
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.'))
    .map(entry => ({ name: entry.name, path: join(current, entry.name), kind: 'dir' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const files = entries
    .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
    .map(entry => ({ name: entry.name, path: join(current, entry.name), kind: 'file' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const parent = dirname(current);
  return { ok: true, path: current, parent: parent === current ? null : parent, entries: [...dirs, ...files].slice(0, MAX_DIRECTORY_ENTRIES) };
}

export async function handlePostRepoPickerRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
  if (pathname !== '/api/studio/repos/browse-directory') return false;
  if (reqMethod !== 'POST') {
    sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' });
    return true;
  }
  if (!mut.requireV1Csrf()) return true;
  if (await mut.rejectIfConsumerLocked('浏览本地项目目录')) return true;
  if (ctx.readonlyLocked === true || !ctx.activeWritable) {
    sendJson(res, 403, { ok: false, code: 'READONLY_MODE', i18nKey: 'server.error.routes_post_repo_picker_4', i18nParams: {  }, error: '当前处于只读模式，无法浏览本地目录。', ...mut.issueNextCsrfFields() });
    return true;
  }
  const result = await listLocalDirectories(mut.body?.path, { fallbackPath: ctx.activeRootReal || ctx.effectiveHomeDir });
  if (!result.ok) {
    sendJson(res, 400, { ok: false, code: result.code, error: result.error, ...mut.issueNextCsrfFields() });
    return true;
  }
  sendJson(res, 200, {
    ok: true,
    path: result.path,
    parent: result.parent,
    entries: result.entries,
    homePath: typeof ctx.effectiveHomeDir === 'string' ? ctx.effectiveHomeDir : null,
    projectRoot: typeof ctx.activeRootReal === 'string' ? ctx.activeRootReal : (typeof ctx.activeRoot === 'string' ? ctx.activeRoot : null),
    ...mut.issueNextCsrfFields(),
  });
  return true;
}
