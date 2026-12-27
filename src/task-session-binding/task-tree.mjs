// @requirement REQ-STUDIO-018
// @feature STU021
// @scenario S-026
// 零手填三级优先级任务树派生（execution_plan > acp_update_steps > handoff_md）与制品标题映射。

import { existsSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { humanizeDocumentBaseTitle } from '../human-semantic-summary.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import {
  SOURCE_PRIORITY_ORDER,
  extractInlineWritePaths,
  normalizeRelativeWritePath,
  normalizeTaskStatus,
  normalizeTitleKey,
} from './constants-and-metrics.mjs';
import {
  extractMarkdownDocTitle,
  finalizeTaskSemanticFields,
  isDeprecatedSpecStatus,
  parseMarkdownPlanDoc,
  parseSpecFrontmatter,
} from './plan-parser.mjs';
import { reconcileSpecTaskStatusConflicts } from '../human-semantic-summary/completion-status.mjs';

async function readSafeWorkspaceDocs(workspaceRoot) {
  const rootReal = resolve(String(workspaceRoot || '.'));
  const planDocs = [];
  const candidateDirs = [
    join(rootReal, 'plans'),
    join(rootReal, 'artifacts', 'plans'),
    join(rootReal, 'artifacts', 'specs'),
  ];

  let localPlansCount = 0;
  for (const dir of candidateDirs) {
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      if (dir.endsWith('specs') && !ent.name.startsWith('SPEC-')) continue;
      const abs = join(dir, ent.name);
      try {
        const st = await lstat(abs);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) continue;
        planDocs.push({ path: abs, content: await readFile(abs, 'utf8') });
        if (!dir.endsWith('specs')) localPlansCount += 1;
      } catch {}
    }
  }

  // 工作区自身缺少 plans/*.md 时，安全探测同父目录下相邻治理仓 plans/*.md 中匹配本仓核心词的非 handoff 计划文件
  if (localPlansCount === 0) {
    const parentDir = dirname(rootReal);
    const rootTokens = basename(rootReal)
      .toLowerCase()
      .split(/[-_.]+/)
      .filter(tok => tok.length >= 3 && !/^(?:skill|family|workspace|repo|project)$/.test(tok));
    const matchKeywords = rootTokens.length > 0 ? rootTokens : [basename(rootReal).toLowerCase()];

    const siblingPortfolioCandidates = new Set();
    const upstreamPath = join(rootReal, 'artifacts', 'upstream-bindings.json');
    try {
      const stUp = await lstat(upstreamPath);
      if (!stUp.isSymbolicLink() && stUp.isFile() && stUp.size <= 1024 * 1024) {
        const upDoc = JSON.parse(await readFile(upstreamPath, 'utf8'));
        if (typeof upDoc?.upstreamPortfolio === 'string' && upDoc.upstreamPortfolio.trim()) {
          const cand = resolve(rootReal, upDoc.upstreamPortfolio.trim());
          if (dirname(cand) === parentDir && cand !== rootReal) {
            siblingPortfolioCandidates.add(cand);
          }
        }
      }
    } catch {}

    const sibEnts = await readdir(parentDir, { withFileTypes: true }).catch(() => []);
    for (const ent of sibEnts) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const cand = join(parentDir, ent.name);
      if (cand === rootReal || siblingPortfolioCandidates.has(cand)) continue;
      if (existsSync(join(cand, 'artifacts', 'portfolio-allocations.json')) && existsSync(join(cand, 'plans'))) {
        siblingPortfolioCandidates.add(cand);
      }
    }

    const addedPlanPaths = new Set();
    for (const portfolioDir of [...siblingPortfolioCandidates].sort()) {
      try {
        const pSt = await lstat(portfolioDir);
        if (pSt.isSymbolicLink() || !pSt.isDirectory()) continue;
        const plansDir = join(portfolioDir, 'plans');
        const plansSt = await lstat(plansDir).catch(() => null);
        if (!plansSt || plansSt.isSymbolicLink() || !plansSt.isDirectory()) continue;
        const pEnts = await readdir(plansDir, { withFileTypes: true });
        pEnts.sort((a, b) => a.name.localeCompare(b.name));
        for (const pe of pEnts) {
          if (!pe.isFile() || !pe.name.endsWith('.md')) continue;
          const lowerName = pe.name.toLowerCase();
          if (lowerName.includes('handoff')) continue;
          if (!matchKeywords.some(kw => lowerName.includes(kw))) continue;
          const abs = join(plansDir, pe.name);
          if (addedPlanPaths.has(abs)) continue;
          const fSt = await lstat(abs);
          if (fSt.isSymbolicLink() || !fSt.isFile() || fSt.size > 2 * 1024 * 1024) continue;
          addedPlanPaths.add(abs);
          planDocs.push({ path: abs, content: await readFile(abs, 'utf8') });
        }
      } catch {}
    }
  }

  let handoffMdContent = null;
  const handoffPath = join(rootReal, 'HANDOFF.md');
  try {
    const st = await lstat(handoffPath);
    if (!st.isSymbolicLink() && st.isFile() && st.size <= 1024 * 1024) {
      handoffMdContent = await readFile(handoffPath, 'utf8');
    }
  } catch {}

  return { planDocs, handoffMdContent };
}

async function readRuntimeAcpAndHandoffArtifacts(layout) {
  const acpSteps = [];
  const handoffSeeds = [];

  const sessionsDir = join(layout.runtimeDir, 'sessions');
  const sessEnts = await readdir(sessionsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of sessEnts) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const p = join(sessionsDir, ent.name);
    try {
      const st = await lstat(p);
      if (st.isSymbolicLink()) continue;
      const doc = JSON.parse(await readFile(p, 'utf8'));
      for (const turn of doc?.turns || []) {
        if (Array.isArray(turn?.planItems)) {
          acpSteps.push(...turn.planItems);
        }
      }
    } catch {}
  }

  const handoffsDir = join(layout.runtimeDir, 'handoffs');
  const handEnts = await readdir(handoffsDir, { withFileTypes: true }).catch(() => []);
  for (const ent of handEnts) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const p = join(handoffsDir, ent.name);
    try {
      const st = await lstat(p);
      if (st.isSymbolicLink()) continue;
      const doc = JSON.parse(await readFile(p, 'utf8'));
      if (Array.isArray(doc?.tasksSeed)) {
        handoffSeeds.push(...doc.tasksSeed);
      }
    } catch {}
  }

  return { acpSteps, handoffSeeds };
}

/**
 * 零手填三级优先级任务派生：execution_plan > acp_update_steps > handoff_md。
 * 优先级 2 仅刷新命中任务动态态或挂接子任务，绝不篡改优先级 1 里程碑与门禁定义。
 */
export async function buildWorkspaceArtifactTitleMap(rootReal) {
  const titleMap = new Map();
  const subDirs = [
    join(rootReal, 'artifacts', 'requirements'),
    join(rootReal, 'artifacts', 'features'),
    join(rootReal, 'artifacts', 'prd', 'features'),
    join(rootReal, 'artifacts', 'scenarios'),
    join(rootReal, 'artifacts', 'stories'),
    join(rootReal, 'artifacts', 'specs'),
    join(rootReal, 'artifacts', 'e2e'),
  ];
  for (const dir of subDirs) {
    const ents = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const abs = join(dir, ent.name);
      try {
        const st = await lstat(abs);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 512 * 1024) continue;
        const raw = await readFile(abs, 'utf8');
        const lines = raw.split(/\r?\n/);
        const rawTitle = extractMarkdownDocTitle(lines);
        const code = basename(ent.name, '.md');
        const cleanTitle = humanizeDocumentBaseTitle(ent.name, rawTitle);
        if (code && cleanTitle && cleanTitle !== code) {
          titleMap.set(code, cleanTitle);
          titleMap.set(code.toUpperCase(), cleanTitle);
          const prefixCode = /^(REQ-[A-Za-z0-9-]+|STU\d+|S-\d+|US-[A-Za-z0-9-]+|SPEC-[A-Za-z0-9-]+|E2E-[A-Za-z0-9-]+)/i.exec(code);
          if (prefixCode) {
            titleMap.set(prefixCode[1], cleanTitle);
            titleMap.set(prefixCode[1].toUpperCase(), cleanTitle);
          }
          const fmId = /^id\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/m.exec(raw.slice(0, 800));
          if (fmId && fmId[1]) {
            titleMap.set(fmId[1], cleanTitle);
            titleMap.set(fmId[1].toUpperCase(), cleanTitle);
          }
        }
      } catch {}
    }
  }
  return titleMap;
}

export async function deriveBusinessTaskTree({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  executionPlanFiles = null,
  acpPlanSteps = null,
  handoffDocs = null,
  handoffBundle = null,
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  const [fsDocs, rtArtifacts, artifactTitleMap] = await Promise.all([
    executionPlanFiles && Array.isArray(executionPlanFiles)
      ? Promise.resolve({ planDocs: executionPlanFiles.map(d => (typeof d === 'string' ? { content: d } : d)), handoffMdContent: null })
      : readSafeWorkspaceDocs(layout.rootReal),
    readRuntimeAcpAndHandoffArtifacts(layout),
    buildWorkspaceArtifactTitleMap(layout.rootReal),
  ]);

  const milestones = [];
  const tasks = [];
  const taskById = new Map();
  const taskByNormTitle = new Map();

  const registerTask = task => {
    finalizeTaskSemanticFields(task, artifactTitleMap);
    tasks.push(task);
    taskById.set(task.taskId, task);
    const tKey = normalizeTitleKey(task.title);
    if (tKey) taskByNormTitle.set(tKey, task);
  };

  // 优先级 1：权威执行计划（多文档自动生成的里程碑编号冲突时顺序顺延重映射，绝不丢失或错并）
  const usedAutoMsIds = new Set();
  const findNextAutoMsId = () => {
    let n = 1;
    while (milestones.some(x => x.milestoneId === `M${n}`) || usedAutoMsIds.has(`M${n}`)) {
      n += 1;
    }
    const id = `M${n}`;
    usedAutoMsIds.add(id);
    return id;
  };
  const usedSpecIds = new Set();
  for (const doc of fsDocs.planDocs) {
    const docPathStr = String(doc.path || '').replace(/\\/g, '/');
    const isSpecDoc = /(?:^|\/)artifacts\/specs\/SPEC-[^/]+\.md$/i.test(docPathStr)
      || (basename(docPathStr).toUpperCase().startsWith('SPEC-') && basename(docPathStr).toLowerCase().endsWith('.md'));
    let specContext = null;
    if (isSpecDoc) {
      const rawSpec = String(doc.content || '');
      const fm = parseSpecFrontmatter(rawSpec);
      if (isDeprecatedSpecStatus(fm.status)) continue;
      const fileStem = basename(docPathStr, '.md');
      const specId = (fm.id || fileStem || '').trim();
      if (!specId) continue;
      if (usedSpecIds.has(specId)) continue;
      usedSpecIds.add(specId);
      const specTitle = (fm.title || extractMarkdownDocTitle(rawSpec.split(/\r?\n/)) || fileStem || specId).trim();
      const specRelPath = docPathStr && docPathStr.startsWith('/')
        ? relative(layout.rootReal, docPathStr).split('\\').join('/')
        : docPathStr;
      specContext = {
        specId,
        specTitle,
        specStatus: fm.status || '',
        specRelPath,
        relatedRequirements: fm.relatedRequirements,
      };
    }
    const parsed = parseMarkdownPlanDoc(doc.content || '', 'execution_plan', {
      docPath: doc.path || '',
      titleMap: artifactTitleMap,
      specContext,
    });
    const msIdMap = new Map();
    for (const ms of parsed.milestones) {
      const { _isAutoGeneratedId, ...cleanMs } = ms;
      let targetMsId = cleanMs.milestoneId;
      if (_isAutoGeneratedId && milestones.some(x => x.milestoneId === targetMsId)) {
        targetMsId = findNextAutoMsId();
        msIdMap.set(cleanMs.milestoneId, targetMsId);
      } else {
        usedAutoMsIds.add(targetMsId);
      }
      if (!milestones.some(x => x.milestoneId === targetMsId)) {
        milestones.push({ ...cleanMs, milestoneId: targetMsId, orderIndex: milestones.length });
      }
    }
    for (const t of parsed.tasks) {
      const mappedMsId = msIdMap.get(t.milestoneId) || t.milestoneId;
      if (!taskById.has(t.taskId)) {
        registerTask({ ...t, milestoneId: mappedMsId });
      }
    }
  }

  // 优先级 2：ACP update_steps / TodoWrite 流式步骤
  const allAcpSteps = [
    ...(Array.isArray(acpPlanSteps) ? acpPlanSteps : []),
    ...rtArtifacts.acpSteps,
  ];
  for (let idx = 0; idx < allAcpSteps.length; idx += 1) {
    const step = allAcpSteps[idx];
    if (!step || typeof step !== 'object') continue;
    const sid = String(step.stepId || step.taskId || step.id || `ACP-${idx + 1}`);
    const title = String(step.title || step.content || sid).trim();
    const status = normalizeTaskStatus(step.status);
    const tKey = normalizeTitleKey(title);
    const hitP1 = taskById.get(sid) || (tKey ? taskByNormTitle.get(tKey) : null);

    if (hitP1) {
      // 仅刷新动态运行态，绝不篡改优先级 1 里程碑或 Gate 定义
      hitP1.status = status;
      if (Number.isFinite(Number(step.elapsedMs ?? step.durationMs))) {
        hitP1.elapsedMs = Number(step.elapsedMs ?? step.durationMs);
      }
      if (Array.isArray(step.expectedWritePaths) && hitP1.expectedWritePaths.length === 0) {
        hitP1.expectedWritePaths = step.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean);
        finalizeTaskSemanticFields(hitP1, artifactTitleMap);
      }
      continue;
    }

    const parentTask = step.parentId ? taskById.get(String(step.parentId)) : null;
    const targetMilestoneId = parentTask?.milestoneId
      || step.milestoneId
      || milestones.find(m => m.status !== 'done')?.milestoneId
      || milestones[0]?.milestoneId
      || 'M1';
    if (!milestones.some(m => m.milestoneId === targetMilestoneId)) {
      milestones.push({
        milestoneId: targetMilestoneId,
        title: '流式计划推进阶段',
        orderIndex: milestones.length,
        status: 'in_progress',
        gateName: null,
      });
    }
    registerTask({
      taskId: sid,
      milestoneId: targetMilestoneId,
      parentTaskId: parentTask ? parentTask.taskId : (step.parentTaskId || null),
      title,
      status,
      sourceKind: 'acp_update_steps',
      dependsOnTaskIds: Array.isArray(step.dependsOn) ? step.dependsOn.map(String) : [],
      gateName: null,
      expectedWritePaths: Array.isArray(step.expectedWritePaths)
        ? step.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean)
        : extractInlineWritePaths(title),
      boundSessionIds: [],
      overnightPolicy: null,
    });
  }

  // 优先级 3：HANDOFF.md 或 handoff-bundle@1 tasksSeed 兜底
  const handoffTextSources = [
    ...(fsDocs.handoffMdContent ? [fsDocs.handoffMdContent] : []),
    ...(Array.isArray(handoffDocs) ? handoffDocs.map(d => (typeof d === 'string' ? d : d?.content || '')) : []),
  ];
  const handoffItems = [
    ...rtArtifacts.handoffSeeds,
    ...(Array.isArray(handoffBundle?.tasksSeed) ? handoffBundle.tasksSeed : []),
  ];
  for (const md of handoffTextSources) {
    if (!md) continue;
    const parsedH = parseMarkdownPlanDoc(md, 'handoff_md');
    for (const t of parsedH.tasks) handoffItems.push(t);
  }

  for (let idx = 0; idx < handoffItems.length; idx += 1) {
    const item = handoffItems[idx];
    if (!item || typeof item !== 'object') continue;
    const tid = String(item.taskId || item.id || `HO-${idx + 1}`);
    const title = String(item.title || tid).trim();
    const tKey = normalizeTitleKey(title);
    if (taskById.has(tid) || (tKey && taskByNormTitle.get(tKey))) {
      continue; // 优先级 1 或 2 已覆盖，去重跳过
    }
    const msId = item.milestoneId || 'M_HANDOFF';
    if (!milestones.some(m => m.milestoneId === msId)) {
      milestones.push({
        milestoneId: msId,
        title: '接力续跑待办',
        orderIndex: milestones.length,
        status: 'todo',
        gateName: null,
      });
    }
    registerTask({
      taskId: tid,
      milestoneId: msId,
      parentTaskId: item.parentTaskId || null,
      title,
      status: normalizeTaskStatus(item.status),
      sourceKind: 'handoff_md',
      dependsOnTaskIds: Array.isArray(item.dependsOnTaskIds) ? item.dependsOnTaskIds.map(String) : [],
      gateName: item.gateName || null,
      expectedWritePaths: Array.isArray(item.expectedWritePaths)
        ? item.expectedWritePaths.map(p => normalizeRelativeWritePath(p, layout.rootReal)).filter(Boolean)
        : extractInlineWritePaths(title),
      boundSessionIds: [],
      overnightPolicy: null,
    });
  }

  reconcileSpecTaskStatusConflicts(milestones, tasks);

  return {
    sourcePriorityOrder: [...SOURCE_PRIORITY_ORDER],
    milestones,
    tasks,
  };
}
