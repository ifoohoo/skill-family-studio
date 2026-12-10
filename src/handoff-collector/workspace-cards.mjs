// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// 工作区只读扫描与四卡核对台装配（零工作区写入）

import { existsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import {
  inspectWorkbookSheets,
  scanSelectedSheetsSensitivity,
} from '../sheet-guard.mjs';
import {
  DRAFT_NAME_RE,
  SCRIPT_EXTENSIONS,
  SKIP_SCAN_DIRS,
  VERSIONED_STEM_RE,
  extractRedlinesFromText,
  extractTasksFromMarkdown,
  readBoundedTextNoSymlink,
  toRelPosixPath,
} from './shared.mjs';

export async function scanWorkspaceFilesReadOnly(rootReal) {
  const scripts = [];
  const workbooks = [];
  const deliverables = [];
  const markdownPlans = [];

  const walk = async (dirAbs, relPrefix, depth) => {
    if (depth > 4) return;
    const ents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_SCAN_DIRS.has(ent.name)) continue;
      if (ent.name.startsWith('.') && ent.name !== '.studio-workspace.json') continue;
      const abs = join(dirAbs, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const st = await lstat(abs).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await walk(abs, rel, depth + 1);
      } else if (st.isFile()) {
        const ext = extname(ent.name).toLowerCase();
        if (SCRIPT_EXTENSIONS.has(ext)) {
          scripts.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs, size: st.size });
        } else if (ext === '.xlsx' || ext === '.xlsm') {
          workbooks.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs, size: st.size });
        } else if (ext === '.html') {
          deliverables.push({ abs, rel, name: ent.name, kind: 'html_report', mtimeMs: st.mtimeMs });
        } else if (ext === '.md') {
          if (/^(?:HANDOFF|AGENTS|README|task|implementation_plan)\.md$/i.test(ent.name) || /^(?:plans|artifacts\/specs)\//i.test(rel)) {
            markdownPlans.push({ abs, rel, name: ent.name, mtimeMs: st.mtimeMs });
          }
          if (/^HANDOFF\.md$/i.test(ent.name) || /^artifacts\/specs\/SPEC-/i.test(rel) || /^plans\//i.test(rel)) {
            deliverables.push({ abs, rel, name: ent.name, kind: 'markdown_anchor', mtimeMs: st.mtimeMs });
          }
        }
      }
    }
  };

  await walk(rootReal, '', 0);
  return { scripts, workbooks, deliverables, markdownPlans };
}

function parseVersionedFamily(baseName) {
  const ext = extname(baseName);
  const rawStem = ext ? baseName.slice(0, -ext.length) : baseName;
  const verMatch = VERSIONED_STEM_RE.exec(rawStem);
  if (!verMatch) {
    return { familyStem: rawStem.toLowerCase(), versionTuple: [0] };
  }
  const nums = verMatch[2].split('.').map(n => Number.parseInt(n, 10) || 0);
  return { familyStem: verMatch[1].toLowerCase(), versionTuple: nums };
}

function compareVersionTuples(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export async function buildPrimaryVsDraftCard(scripts, sessionScripts) {
  const sessionSet = new Set((sessionScripts || []).map(s => s.replace(/^\.\//, '')));
  const relSet = new Set(scripts.map(s => s.rel));
  const importedByMap = new Map(scripts.map(s => [s.rel, new Set()]));

  for (const s of scripts.slice(0, 120)) {
    const text = await readBoundedTextNoSymlink(s.abs, 256 * 1024).catch(() => '');
    const importRe = /(?:import\s+[\s\S]*?from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = importRe.exec(text)) !== null) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      const targetDir = dirname(s.rel);
      const resolvedRel = join(targetDir === '.' ? '' : targetDir, spec).replace(/\\/g, '/');
      for (const cand of [resolvedRel, `${resolvedRel}.mjs`, `${resolvedRel}.js`, `${resolvedRel}.ts`, `${resolvedRel}/index.mjs`]) {
        if (relSet.has(cand)) {
          importedByMap.get(cand)?.add(s.rel);
        }
      }
    }
  }

  // 识别同目录下存在明确更高版本（如 foo.py -> foo_v2.py -> foo_v4.py）的历史旧版本脚本
  const familyMaxByKey = new Map();
  const parsedByRel = new Map();
  for (const s of scripts) {
    const base = basename(s.rel);
    const dir = dirname(s.rel);
    const ext = extname(base).toLowerCase();
    const info = parseVersionedFamily(base);
    const key = `${dir}::${info.familyStem}::${ext}`;
    parsedByRel.set(s.rel, { ...info, key });
    const prev = familyMaxByKey.get(key);
    if (!prev || compareVersionTuples(info.versionTuple, prev.versionTuple) > 0) {
      familyMaxByKey.set(key, { rel: s.rel, base, versionTuple: info.versionTuple });
    }
  }

  const primaryScripts = [];
  const draftScripts = [];
  const items = [];

  for (const s of scripts) {
    const base = basename(s.rel);
    const importedBy = [...(importedByMap.get(s.rel) || [])];
    const mentionedInSession = sessionSet.has(s.rel) || sessionSet.has(base);
    const isDraftName = DRAFT_NAME_RE.test(base) || /(?:^|\/)(?:tmp|drafts?|scratch|archive|backup)\//i.test(s.rel);
    const meta = parsedByRel.get(s.rel);
    const famMax = meta ? familyMaxByKey.get(meta.key) : null;
    const isSupersededVersion = Boolean(
      famMax &&
      famMax.rel !== s.rel &&
      compareVersionTuples(famMax.versionTuple, meta.versionTuple) > 0,
    );

    const classification = (isDraftName || isSupersededVersion) && !mentionedInSession && importedBy.length === 0
      ? 'draft'
      : 'primary';

    const reasons = [];
    if (mentionedInSession) reasons.push('宿主近期会话引用');
    if (importedBy.length > 0) reasons.push(`被 ${importedBy.length} 个脚本导入`);
    if (isSupersededVersion) reasons.push(`存在更高版本 ${famMax.base}，当前为历史旧版本`);
    if (isDraftName) reasons.push('命名或目录符合草稿/废弃/临时特征');
    if (reasons.length === 0) reasons.push('工作区常规源码文件');

    const item = {
      relPath: s.rel,
      classification,
      reason: reasons.join('，'),
      mtimeIso: new Date(s.mtimeMs).toISOString(),
      importedBy,
      mentionedInSession,
    };
    items.push(item);
    if (classification === 'primary') primaryScripts.push(item);
    else draftScripts.push(item);
  }

  return {
    cardId: 'handoff-card-pipeline',
    title: '主干脚本 vs 历史草稿分拣',
    primaryScripts,
    draftScripts,
    items,
  };
}

export async function buildSheetHealthCard(workbooks) {
  const probes = [];
  let hasSensitiveWorkbooks = false;

  for (const wb of workbooks.slice(0, 12)) {
    try {
      const catalog = await inspectWorkbookSheets({ xlsxPath: wb.abs });
      const visibleNames = (catalog.sheets || []).map(s => s.sheetName);
      const scan = visibleNames.length > 0
        ? await scanSelectedSheetsSensitivity({
            xlsxPath: wb.abs,
            selectedSheetNames: visibleNames.slice(0, 5),
            headerRowsLimit: 3,
            endpointTier: 'public_cloud',
          })
        : { sensitiveColumns: [], intercepted: false, canGenerateSurrogate: false };

      if (scan.sensitiveColumns?.length > 0) {
        hasSensitiveWorkbooks = true;
      }
      probes.push({
        relPath: wb.rel,
        fileName: wb.name,
        sheets: catalog.sheets || [],
        sensitiveColumns: scan.sensitiveColumns || [],
        intercepted: Boolean(scan.intercepted),
        canGenerateSurrogate: Boolean(scan.canGenerateSurrogate),
        tokenCost: 0,
      });
    } catch (err) {
      probes.push({
        relPath: wb.rel,
        fileName: wb.name,
        sheets: [],
        sensitiveColumns: [],
        intercepted: false,
        canGenerateSurrogate: false,
        tokenCost: 0,
        probeError: err?.message || '无法解析工作簿',
      });
    }
  }

  return {
    cardId: 'handoff-card-sheet-probe',
    title: '源表零 Token 探针与隐私替身',
    workbooks: probes,
    hasSensitiveWorkbooks,
    tokenCost: 0,
  };
}

export function buildDeliveryAnchorsCard(workspaceDeliverables, sessionDeliverables, rootReal) {
  const seen = new Set();
  const anchors = [];

  for (const d of workspaceDeliverables) {
    if (seen.has(d.rel)) continue;
    seen.add(d.rel);
    anchors.push({
      kind: d.kind,
      label: basename(d.rel),
      relPath: d.rel,
      existsInWorkspace: true,
      deprecated: DRAFT_NAME_RE.test(basename(d.rel)),
      source: 'workspace',
      mtimeMs: d.mtimeMs,
      mtimeIso: new Date(d.mtimeMs).toISOString(),
    });
  }

  for (const sPath of sessionDeliverables || []) {
    const clean = toRelPosixPath(sPath, rootReal);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    anchors.push({
      kind: extname(clean).toLowerCase() === '.html' ? 'html_report' : 'session_deliverable',
      label: basename(clean),
      relPath: clean,
      existsInWorkspace: existsSync(join(rootReal, clean)),
      deprecated: DRAFT_NAME_RE.test(basename(clean)),
      source: 'host_session',
      mtimeMs: 0,
      mtimeIso: null,
    });
  }

  // 非废弃锚点优先；同级中 HANDOFF.md / 会话引用 / 最新修改时间优先
  anchors.sort((a, b) => {
    if (a.deprecated !== b.deprecated) return a.deprecated ? 1 : -1;
    const aIsHandoff = /^HANDOFF\.md$/i.test(a.label) ? 1 : 0;
    const bIsHandoff = /^HANDOFF\.md$/i.test(b.label) ? 1 : 0;
    if (aIsHandoff !== bIsHandoff) return bIsHandoff - aIsHandoff;
    return (b.mtimeMs || 0) - (a.mtimeMs || 0);
  });

  return {
    cardId: 'handoff-card-deliverable',
    title: '最新有效交付物锚点',
    anchors: anchors.map(({ mtimeMs: _omit, ...rest }) => rest),
  };
}

export async function buildRedlineLocksAndTasks({ rootReal, markdownPlans, collected }) {
  const redlines = [];
  const seenRedlineText = new Set();
  const pushRedline = (item) => {
    const clean = String(item?.text || '').trim();
    if (!clean || seenRedlineText.has(clean)) return;
    seenRedlineText.add(clean);
    redlines.push({
      id: `rl-${redlines.length + 1}`,
      text: clean,
      source: item.source || 'workspace',
      locked: true,
    });
  };

  for (const r of collected.redlines || []) pushRedline(r);

  const tasksSeed = [...(collected.planItems || [])];
  const seenTasks = new Set(tasksSeed.map(t => t.title));

  for (const md of markdownPlans.slice(0, 12)) {
    const content = await readBoundedTextNoSymlink(md.abs, 256 * 1024).catch(() => '');
    if (!content) continue;
    for (const r of extractRedlinesFromText(content, md.rel, rootReal)) {
      pushRedline(r);
    }
    for (const t of extractTasksFromMarkdown(content, md.rel, rootReal)) {
      if (!seenTasks.has(t.title)) {
        seenTasks.add(t.title);
        tasksSeed.push(t);
      }
    }
  }

  return {
    redlineLocksCard: {
      cardId: 'handoff-card-redlines',
      title: '自动提炼红线门禁锁',
      redlines: redlines.slice(0, 40),
    },
    tasksSeed: tasksSeed.slice(0, 60),
  };
}
