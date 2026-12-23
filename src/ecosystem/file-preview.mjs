// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027
// 受管仓库安全目录树遍历与单文件预览读取（支持草稿叠加层与软链逃逸拦截）

import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { matchesConfiguredArtifactPath } from 'artifact-graph';
import { classifyWorkspaceFileGroup, computeDisambiguatedLabels, describeDocumentIdentity, extractPathDisambiguator } from '../human-semantic-summary.mjs';
import { extractArtifactBrief, renderMarkdownToHtml, sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';
import {
  SKIP_CLONE_DIR_RE,
  TYPE_LABELS,
  classifyLayer,
  exists,
  parseMarkdownFrontmatterSafe,
} from './shared.mjs';
import { loadRepoSchemaSafe } from './workspace-config.mjs';

const TREE_EXCLUDED_NAMES = new Set([
  '.git',
  'node_modules',
  '.runs',
  '.evidence',
  '.skill-family-studio',
  '.artifacts',
  '.DS_Store',
  '.artifact-graph',
  '.cache',
  '.worktrees',
  '.tmp',
  'dist',
  'target',
  '_archives',
  '_worktrees',
  '_runs',
]);

const DOC_EXTS = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc', '.pdf', '.doc', '.docx']);
const SHEET_EXTS = new Set(['.xlsx', '.xls', '.xlsm', '.csv', '.tsv', '.ods']);
const HTML_EXTS = new Set(['.html', '.htm']);
const SCRIPT_EXTS = new Set(['.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.py', '.rb', '.pl']);
const PREVIEW_CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.rs', '.go', '.java', '.kt',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.css', '.scss', '.vue', '.svelte', '.sql',
]);
const CONFIG_EXTS = new Set(['.json', '.yaml', '.yml', '.toml', '.ini', '.conf', '.xml', '.properties']);
const BINARY_PREVIEW_EXTS = new Set([
  '.xlsx', '.xls', '.xlsm', '.ods', '.pdf', '.doc', '.docx', '.ppt', '.pptx',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.zip', '.gz', '.tgz', '.tar', '.7z', '.rar',
  '.wasm', '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.db', '.sqlite', '.sqlite3', '.bin', '.exe', '.dll', '.so', '.dylib',
]);

function classifyTreeEntryCategory(fileName) {
  const ext = extname(String(fileName || '')).toLowerCase();
  if (DOC_EXTS.has(ext)) return 'doc';
  if (SHEET_EXTS.has(ext)) return 'sheet';
  if (HTML_EXTS.has(ext)) return 'html';
  if (SCRIPT_EXTS.has(ext)) return 'script';
  if (PREVIEW_CODE_EXTS.has(ext)) return 'code';
  if (CONFIG_EXTS.has(ext)) return 'config';
  return 'other';
}

function isPathWithinRealBase(baseReal, targetReal) {
  const normBase = baseReal === '/' ? '/' : `${baseReal}/`;
  return targetReal === baseReal || targetReal.startsWith(normBase);
}

function isSensitivePreviewPath(relPath) {
  const segments = String(relPath || '').split('/').filter(Boolean);
  for (const seg of segments) {
    const low = seg.toLowerCase();
    if (
      low === '.env'
      || low.startsWith('.env.')
      || low === '.npmrc'
      || low === '.netrc'
      || low === '.pypirc'
      || low === '.git-credentials'
      || low === '.ssh'
      || low === '.aws'
      || low === '.gnupg'
      || low.endsWith('.pem')
      || low.endsWith('.key')
      || low.endsWith('.p12')
      || low.endsWith('.pfx')
      || low.includes('credentials')
      || low.includes('secret')
    ) {
      return `包含受保护凭据或密钥路径段 (${seg})`;
    }
  }
  return null;
}

async function resolveOptionalDraftOverlayDir(draftFilesOverlayDir) {
  if (typeof draftFilesOverlayDir !== 'string' || !draftFilesOverlayDir.trim()) {
    return null;
  }
  const abs = resolve(draftFilesOverlayDir.trim());
  let st;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw Object.assign(new Error(`无法安全访问草稿叠加目录：${err?.message || abs}`), {
      statusCode: 403,
      code: 'SYMLINK_FORBIDDEN',
    });
  }
  if (st.isSymbolicLink()) {
    throw Object.assign(new Error('安全守卫拒绝使用符号链接作为草稿叠加目录。'), {
      statusCode: 403,
      code: 'SYMLINK_FORBIDDEN',
    });
  }
  if (!st.isDirectory()) return null;
  return realpath(abs).catch(() => null);
}

async function collectSafeDirectoryEntries(baseReal, { limit, fromDraftOverlay = false } = {}) {
  const out = [];
  const queue = [baseReal];
  const visitedDirs = new Set([baseReal]);

  while (queue.length > 0 && out.length < limit) {
    const curDir = queue.shift();
    let dirEnts;
    try {
      dirEnts = await readdir(curDir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirEnts.sort((a, b) => a.name.localeCompare(b.name));
    const subDirs = [];
    for (const ent of dirEnts) {
      if (out.length >= limit) break;
      if (TREE_EXCLUDED_NAMES.has(ent.name) || SKIP_CLONE_DIR_RE.test(ent.name)) continue;
      if (ent.name.startsWith('.') && ent.name !== '.projenrc.js') continue;
      if (ent.isSymbolicLink()) continue;
      const full = join(curDir, ent.name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const itemReal = await realpath(full).catch(() => null);
      if (!itemReal || !isPathWithinRealBase(baseReal, itemReal) || itemReal === baseReal) continue;

      if (st.isDirectory()) {
        if (!visitedDirs.has(itemReal)) {
          visitedDirs.add(itemReal);
          subDirs.push(itemReal);
        }
      } else if (st.isFile()) {
        const rel = relative(baseReal, itemReal).split('\\').join('/');
        if (!rel || rel.startsWith('..') || isSensitivePreviewPath(rel)) continue;
        const ext = extname(ent.name).toLowerCase();
        const category = classifyTreeEntryCategory(ent.name);
        let rawHeading = '';
        if ((ext === '.md' || ext === '.mdx') && st.size > 0 && st.size <= 512 * 1024) {
          try {
            const rawTxt = await readFile(itemReal, 'utf8');
            const headSlice = rawTxt.slice(0, 4096);
            const { frontmatterRaw, body } = stripYamlFrontmatter(headSlice);
            if (frontmatterRaw) {
              const tm = /^title\s*:\s*(.+)$/im.exec(frontmatterRaw);
              if (tm && tm[1].trim()) rawHeading = tm[1].trim().replace(/^["']|["']$/g, '');
            }
            if (!rawHeading) {
              for (const ln of body.split(/\r?\n/)) {
                const t = ln.trim();
                if (t.startsWith('# ')) {
                  rawHeading = t.slice(2).replace(/`/g, '').trim();
                  break;
                }
              }
            }
          } catch {}
        }
        const docIdentity = describeDocumentIdentity(rel, rawHeading);
        out.push({
          path: rel,
          name: ent.name,
          dir: dirname(rel),
          ext,
          category,
          sizeBytes: st.size,
          displayTitle: docIdentity.title || ent.name,
          kindLabel: docIdentity.kindLabel,
          moduleArea: docIdentity.moduleArea,
          isCodeFileName: docIdentity.isCodeFileName,
          ...(fromDraftOverlay ? { fromDraftOverlay: true } : {}),
        });
      }
    }
    for (const sub of subDirs) {
      queue.push(sub);
    }
  }
  return out;
}

async function resolvePreviewCandidateInBase(baseReal, normPath) {
  const candidateAbs = resolve(baseReal, normPath);
  if (!isPathWithinRealBase(baseReal, candidateAbs) || candidateAbs === baseReal) {
    throw Object.assign(new Error('安全守卫拒绝访问仓库边界之外的文件。'), { statusCode: 403 });
  }

  // 逐段核查路径存在性与符号链接逃逸
  const segments = normPath.split('/').filter(Boolean);
  let cursor = baseReal;
  for (const seg of segments) {
    cursor = join(cursor, seg);
    let st;
    try {
      st = await lstat(cursor);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return null;
      }
      throw Object.assign(new Error(`无法安全访问路径：${normPath}`), { statusCode: 403 });
    }
    if (st.isSymbolicLink()) {
      const linkReal = await realpath(cursor).catch(() => null);
      if (!linkReal || !isPathWithinRealBase(baseReal, linkReal)) {
        throw Object.assign(new Error('安全守卫拒绝预览指向仓库边界之外的符号链接文件。'), { statusCode: 403 });
      }
    }
  }

  const targetReal = await realpath(candidateAbs).catch(() => null);
  if (!targetReal || !isPathWithinRealBase(baseReal, targetReal) || targetReal === baseReal) {
    throw Object.assign(new Error('安全守卫拒绝访问仓库边界之外的文件。'), { statusCode: 403 });
  }
  const realRel = relative(baseReal, targetReal).split('\\').join('/');
  const realSensitive = isSensitivePreviewPath(realRel);
  if (realSensitive) {
    throw Object.assign(new Error(`安全守卫拒绝预览敏感文件：${realSensitive}`), {
      statusCode: 403,
      code: 'SENSITIVE_FILE_FORBIDDEN',
    });
  }

  const finalSt = await lstat(targetReal).catch(() => null);
  if (!finalSt || !finalSt.isFile()) {
    throw Object.assign(new Error(`目标路径不是可预览的普通文件：${normPath}`), { statusCode: 400 });
  }
  return { targetReal, finalSt };
}

function normalizeRepoRecordInput(repoRec) {
  if (typeof repoRec === 'string' && repoRec.trim()) {
    const abs = resolve(repoRec.trim());
    return {
      id: basename(abs) || 'repo',
      name: basename(abs) || 'repo',
      realPath: abs,
      configStatus: null,
    };
  }
  if (repoRec && typeof repoRec === 'object') {
    const rawPath = repoRec.realPath || repoRec.live?.realPath || repoRec.path || null;
    return {
      ...repoRec,
      id: repoRec.id || repoRec.publicName || (rawPath ? basename(String(rawPath)) : 'repo'),
      name: repoRec.name || repoRec.publicName || (rawPath ? basename(String(rawPath)) : 'repo'),
      realPath: rawPath,
    };
  }
  return null;
}

function resolveDirectoryTreeGraphLayer(entry, { isConfigured, typeEntries }) {
  const rel = String(entry?.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const segs = rel.split('/').filter(Boolean);
  const topDir = segs.length > 1 ? segs[0] : '.';

  if (!isConfigured) {
    if (topDir === '.') {
      return { graphLayer: 'dir:.', graphLayerLabel: '根目录文件' };
    }
    return { graphLayer: `dir:${topDir}`, graphLayerLabel: `${topDir}/` };
  }

  // 1. 统一共享分类：artifacts/* 与共享源码/测试/说明三组契约
  const groupLabel = classifyWorkspaceFileGroup(rel, { separateTestAndConfig: false });
  if (groupLabel.startsWith('制品层：')) {
    const ARTIFACT_LAYER_KEYS = {
      '制品层：需求与目标': 'artifacts:requirement',
      '制品层：用户故事': 'artifacts:story',
      '制品层：产品特性': 'artifacts:feature',
      '制品层：功能特性': 'artifacts:feature',
      '制品层：架构与设计': 'artifacts:design',
      '制品层：架构设计': 'artifacts:design',
      '制品层：实施规格': 'artifacts:spec',
      '制品层：执行规格': 'artifacts:spec',
      '制品层：业务场景': 'artifacts:scenario',
      '制品层：场景验收': 'artifacts:scenario',
      '制品层：验证与测试': 'artifacts:test',
      '制品层：测试验证': 'artifacts:test',
      '制品层：接口契约': 'artifacts:contract',
      '制品层：架构决策': 'artifacts:decision',
      '制品层：领域模型': 'artifacts:domain',
      '制品层：技能定义': 'artifacts:skill',
      '制品层：测试方案': 'artifacts:test_plan',
      '制品层：审阅记录': 'artifacts:review',
      '制品层：追溯基线': 'artifacts:traceability',
    };
    return { graphLayer: ARTIFACT_LAYER_KEYS[groupLabel] || 'artifacts:general', graphLayerLabel: groupLabel };
  }

  // 2. 自定义配置路径（不在 artifacts/ 下）仍按 schema 类型归入制品层
  if (Array.isArray(typeEntries) && typeEntries.length > 0) {
    for (const [tName, tDef] of typeEntries) {
      if (matchesConfiguredArtifactPath(rel, { types: { [tName]: tDef } })) {
        const ld = classifyLayer(tName, tDef?.layer);
        const layerKey = `artifacts:${ld?.id || ld?.key || tName}`;
        const layerLabel = ld?.label
          ? `制品层：${ld.label}`
          : `制品层：${tDef?.displayName || TYPE_LABELS[tName] || tName}`;
        return { graphLayer: layerKey, graphLayerLabel: layerLabel };
      }
    }
  }

  // 3. 源码与技能实现（含共享测试与代码后缀集合）
  if (groupLabel === '源码与技能实现') {
    return { graphLayer: 'code_and_skills', graphLayerLabel: groupLabel };
  }

  // 4. 业务样表与说明文件
  return { graphLayer: 'business_docs', graphLayerLabel: '业务样表与说明文件' };
}

/**
 * 列出受管仓库或普通业务目录的安全文件树（广度优先遍历，支持草稿叠加层并严防软链逃逸）。
 */
export async function listRepoDirectoryTree(
  repoRecOrRoot,
  optsOrUnused = {},
  extraOpts = {},
) {
  const repoRec = normalizeRepoRecordInput(repoRecOrRoot);
  if (!repoRec?.realPath) {
    throw Object.assign(new Error('缺少目标仓库路径信息。'), { statusCode: 400 });
  }
  const mergedOpts = {
    ...(optsOrUnused && typeof optsOrUnused === 'object' ? optsOrUnused : {}),
    ...(extraOpts && typeof extraOpts === 'object' ? extraOpts : {}),
  };
  const {
    maxEntries = 400,
    configStatus = null,
    draftFilesOverlayDir = null,
  } = mergedOpts;
  const repoReal = await realpath(resolve(String(repoRec.realPath))).catch(() => null);
  if (!repoReal) {
    throw Object.assign(new Error('目标仓库目录不存在。'), { statusCode: 404 });
  }
  const overlayReal = await resolveOptionalDraftOverlayDir(draftFilesOverlayDir);

  const limit = Number.isFinite(Number(maxEntries)) && Number(maxEntries) > 0
    ? Math.min(2000, Math.round(Number(maxEntries)))
    : 400;

  const hasOverlayConfig = overlayReal ? await exists(join(overlayReal, 'artifact-graph.config.yaml')) : false;
  const effectiveConfigStatus = configStatus
    || repoRec.configStatus
    || ((hasOverlayConfig || (await exists(join(repoReal, 'artifact-graph.config.yaml')))) ? 'ok' : 'unconfigured');
  const isConfigured = effectiveConfigStatus !== 'unconfigured';

  let typeEntries = [];
  if (isConfigured) {
    const schemaBase = hasOverlayConfig && overlayReal ? overlayReal : repoReal;
    const loadedSchema = await loadRepoSchemaSafe(schemaBase).catch(() => null);
    if (loadedSchema?.schema?.types && typeof loadedSchema.schema.types === 'object') {
      typeEntries = Object.entries(loadedSchema.schema.types).sort((a, b) => {
        const score = def => Math.max(
          ...(def?.paths ?? []).map(p => (p.includes('*') ? 0 : 1e5) + p.length - ((p.match(/\*/g) ?? []).length * 1e3)),
          0,
        );
        return score(b[1]) - score(a[1]) || a[0].localeCompare(b[0]);
      });
    }
  }

  const repoEntries = await collectSafeDirectoryEntries(repoReal, { limit, fromDraftOverlay: false });
  const overlayEntries = overlayReal
    ? await collectSafeDirectoryEntries(overlayReal, { limit, fromDraftOverlay: true })
    : [];

  const mergedByPath = new Map();
  for (const item of repoEntries) mergedByPath.set(item.path, item);
  for (const item of overlayEntries) mergedByPath.set(item.path, item);

  const entries = [...mergedByPath.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, limit);

  const disambigList = computeDisambiguatedLabels(entries, {
    getTitle: item => item.displayTitle || item.name,
    getId: item => item.path,
    getContextHint: item => extractPathDisambiguator(item.path, item.name),
  });
  entries.forEach((entry, idx) => {
    const d = disambigList[idx];
    if (d) {
      entry.isColliding = d.isColliding;
      entry.disambigSuffix = d.disambigSuffix;
      entry.fullLabel = d.fullLabel;
    }
    const gl = resolveDirectoryTreeGraphLayer(entry, { isConfigured, typeEntries });
    entry.graphLayer = gl.graphLayer;
    entry.graphLayerLabel = gl.graphLayerLabel;
  });

  const summary = {
    totalFiles: entries.length,
    docCount: 0,
    scriptCount: 0,
    sheetCount: 0,
    htmlReportCount: 0,
    codeCount: 0,
  };
  for (const e of entries) {
    if (e.category === 'doc') summary.docCount += 1;
    else if (e.category === 'script') summary.scriptCount += 1;
    else if (e.category === 'sheet') summary.sheetCount += 1;
    else if (e.category === 'html') summary.htmlReportCount += 1;
    else if (e.category === 'code') summary.codeCount += 1;
  }

  return {
    ok: true,
    repoId: repoRec.id,
    repoName: repoRec.name,
    configStatus: effectiveConfigStatus,
    ...(overlayReal ? { hasDraftOverlay: true } : {}),
    summary,
    entries,
  };
}

/**
 * 安全读取仓库内任意受管单文件预览内容（支持草稿叠加层优先读取，拦截越界路径与敏感凭据文件）。
 */
export async function readRepoPreviewFile(
  repoRecOrRoot,
  relPathOrOpts = {},
  extraOpts = {},
) {
  const repoRec = normalizeRepoRecordInput(repoRecOrRoot);
  if (!repoRec?.realPath) {
    throw Object.assign(new Error('缺少目标仓库路径信息。'), { statusCode: 400 });
  }
  const baseOpts = typeof relPathOrOpts === 'string'
    ? { path: relPathOrOpts }
    : (relPathOrOpts && typeof relPathOrOpts === 'object' ? relPathOrOpts : {});
  const mergedOpts = {
    ...baseOpts,
    ...(extraOpts && typeof extraOpts === 'object' ? extraOpts : {}),
  };
  const { path: relPath, maxBytes = 262144, draftFilesOverlayDir = null } = mergedOpts;
  const rawRel = String(relPath ?? '').trim();
  if (!rawRel) {
    throw Object.assign(new Error('缺少文件路径参数 path。'), { statusCode: 400 });
  }
  if (rawRel.includes('\0')) {
    throw Object.assign(new Error('安全守卫拒绝预览包含空字节的非法路径。'), { statusCode: 403 });
  }

  const normPath = rawRel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normPath || isAbsolute(rawRel) || normPath.startsWith('/') || normPath.split('/').includes('..')) {
    throw Object.assign(new Error('安全守卫拒绝路径穿越或绝对路径文件预览。'), { statusCode: 403 });
  }

  const sensitiveHit = isSensitivePreviewPath(normPath);
  if (sensitiveHit) {
    throw Object.assign(new Error(`安全守卫拒绝预览敏感文件：${sensitiveHit}`), {
      statusCode: 403,
      code: 'SENSITIVE_FILE_FORBIDDEN',
    });
  }

  const repoReal = await realpath(resolve(String(repoRec.realPath))).catch(() => null);
  if (!repoReal) {
    throw Object.assign(new Error('目标仓库目录不存在。'), { statusCode: 404 });
  }
  const overlayReal = await resolveOptionalDraftOverlayDir(draftFilesOverlayDir);

  let fromDraftOverlay = false;
  let resolvedTarget = overlayReal ? await resolvePreviewCandidateInBase(overlayReal, normPath) : null;
  if (resolvedTarget) {
    fromDraftOverlay = true;
  } else {
    resolvedTarget = await resolvePreviewCandidateInBase(repoReal, normPath);
  }
  if (!resolvedTarget) {
    throw Object.assign(new Error(`未找到指定文件：${normPath}`), { statusCode: 404 });
  }

  const { targetReal, finalSt } = resolvedTarget;

  const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
    ? Math.min(2 * 1024 * 1024, Math.round(Number(maxBytes)))
    : 262144;
  const toRead = Math.min(finalSt.size, effectiveMaxBytes);
  const buf = Buffer.allocUnsafe(toRead);
  let bytesRead = 0;
  if (toRead > 0) {
    const fh = await open(targetReal, 'r');
    try {
      const readRes = await fh.read(buf, 0, toRead, 0);
      bytesRead = readRes.bytesRead;
    } finally {
      await fh.close();
    }
  }
  const slice = buf.subarray(0, bytesRead);
  const ext = extname(normPath).toLowerCase();
  const category = classifyTreeEntryCategory(normPath);
  const isBinary = BINARY_PREVIEW_EXTS.has(ext) || slice.includes(0);

  if (isBinary) {
    return {
      ok: true,
      repoId: repoRec.id,
      path: normPath,
      ext,
      category,
      sizeBytes: finalSt.size,
      binary: true,
      ...(fromDraftOverlay ? { fromDraftOverlay: true } : {}),
      content: '',
      renderedHtml: '',
    };
  }

  const truncated = finalSt.size > effectiveMaxBytes;
  const content = sanitizePublicText(slice.toString('utf8'));
  let renderedHtml = '';
  if (ext === '.md' || ext === '.mdx') {
    const { frontmatter, body } = parseMarkdownFrontmatterSafe(content);
    const brief = extractArtifactBrief({
      rawText: body,
      frontmatter,
      fallbackTitle: String(frontmatter.title || basename(normPath)),
      code: String(frontmatter.id || ''),
      typeLabel: '文件预览',
      path: normPath,
    });
    const rendered = renderMarkdownToHtml(body, {
      idPrefix: 'preview-sec',
      heroMeta: {
        title: brief.title || String(frontmatter.title || basename(normPath)),
        summary: brief.summary,
        code: String(frontmatter.id || ''),
        typeLabel: '文件预览',
        path: normPath,
        status: String(frontmatter.status || ''),
        frontmatter,
      },
    });
    renderedHtml = rendered.html;
  }

  return {
    ok: true,
    repoId: repoRec.id,
    path: normPath,
    ext,
    category,
    sizeBytes: finalSt.size,
    binary: false,
    truncated,
    ...(fromDraftOverlay ? { fromDraftOverlay: true } : {}),
    content,
    renderedHtml,
  };
}
