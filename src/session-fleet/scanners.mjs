// @feature STU006
// @feature STU003
// 外部 IDE（Antigravity / Claude / Codex / Kimi）与本地快照目录只读扫描器

import { realpathSync } from 'node:fs';
import { lstat, open, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { buildFamilyFromParsedSessions, parseAntigravityTranscript } from './antigravity.mjs';
import { parseClaudeSessionJsonl } from './claude.mjs';
import { parseCodexSessionJsonl, parseKimiSession } from './codex-kimi.mjs';
import {
  MAX_FLEET_JSON_BYTES,
  SENSITIVE_PATH_RE,
  UUID_ID_RE,
  inferRoleBadge,
  readJsonlLinesBounded,
  readWindowUtf8,
  sanitizeFleetText,
  summarizeDutyFromPrompt,
} from './shared.mjs';

function normalizeScanPath(rawPath) {
  const s = String(rawPath ?? '').trim().replace(/\\+/g, '/');
  if (!s) return '';
  return s === '/' ? '/' : s.replace(/\/+$/, '');
}

function resolveScanRealPath(rawPath) {
  const norm = normalizeScanPath(rawPath);
  if (!norm) return '';
  try {
    return normalizeScanPath(realpathSync(norm));
  } catch {
    return norm;
  }
}

export function isPathWithinRepoRoot(candidatePath, repoRoot) {
  const cand = normalizeScanPath(candidatePath);
  const root = normalizeScanPath(repoRoot);
  if (!cand || !root) return false;
  if (root === '/') return cand.startsWith('/');
  if (cand === root || cand.startsWith(`${root}/`)) return true;
  const candReal = resolveScanRealPath(cand);
  const rootReal = resolveScanRealPath(root);
  return Boolean(candReal && rootReal && (candReal === rootReal || candReal.startsWith(`${rootReal}/`)));
}

export function createRepoMatcher({ root, rootReal, rootName, knownRepos, repoNames }) {
  return (fam, rawCwd = '', rawWorkspaceRoot = '') => {
    const cleanCwd = normalizeScanPath(rawCwd || fam?._rawCwd || fam?.cwd || '');
    const cleanWorkspaceRoot = normalizeScanPath(rawWorkspaceRoot || fam?._workspaceRoot || fam?.workspaceRoot || '');
    const allWritePaths = (fam.agents || []).flatMap(a => a.writePaths || []);
    let matchedCurrentRoot = false;
    let matchedName = '';
    const hasExplicitDir = Boolean(cleanCwd || cleanWorkspaceRoot);

    if (hasExplicitDir) {
      const cwdIn = cleanCwd ? (isPathWithinRepoRoot(cleanCwd, rootReal) || isPathWithinRepoRoot(cleanCwd, root)) : true;
      const wsIn = cleanWorkspaceRoot ? (isPathWithinRepoRoot(cleanWorkspaceRoot, rootReal) || isPathWithinRepoRoot(cleanWorkspaceRoot, root)) : true;
      if (cwdIn && wsIn) {
        matchedCurrentRoot = true;
        matchedName = rootName;
      } else {
        const dirCandidates = [cleanCwd, cleanWorkspaceRoot].filter(Boolean);
        const hitRepo = (knownRepos || []).find(kr => dirCandidates.some(p => isPathWithinRepoRoot(p, kr.realPath)));
        matchedCurrentRoot = false;
        matchedName = hitRepo ? hitRepo.name : basename(dirCandidates[0]);
      }
    } else if (allWritePaths.some(wp => isPathWithinRepoRoot(wp, rootReal) || isPathWithinRepoRoot(wp, root))) {
      matchedCurrentRoot = true;
      matchedName = rootName;
    } else if (allWritePaths.length > 0) {
      const hitRepo = (knownRepos || []).find(kr => allWritePaths.some(wp => isPathWithinRepoRoot(wp, kr.realPath)));
      if (hitRepo) {
        matchedCurrentRoot = Boolean(hitRepo.isCurrentRoot);
        matchedName = hitRepo.name;
      }
    }

    if (!matchedName && !hasExplicitDir) {
      const hintCandidates = new Set([
        fam.repoHint,
        ...(fam.workspaceHints || []),
      ].filter(Boolean));
      matchedName = [...repoNames].find(rn => hintCandidates.has(rn)) || '';
      if (matchedName && (matchedName === rootName || matchedName === basename(root))) {
        matchedCurrentRoot = true;
      }
    }

    if (matchedName && (!fam.repoHint || !repoNames.has(fam.repoHint))) {
      fam.repoHint = matchedName;
    }
    fam.repoMatched = Boolean(matchedName) && matchedCurrentRoot;
    fam._matchedCurrentRoot = matchedCurrentRoot;
    fam.belongsToCurrentRepo = matchedCurrentRoot;
    fam.repoScope = matchedCurrentRoot ? 'current_repo' : 'other_repo';
    if (cleanCwd) fam._matchedCwd = cleanCwd;
    if (cleanWorkspaceRoot) fam._matchedWorkspaceRoot = cleanWorkspaceRoot;
  };
}

export async function scanAntigravityFamilies({ brainDir, maxAntigravityDirs, evaluateRepoMatch, families, sourcesScanned }) {
  // 1. 扫描 Antigravity 多智能体会话日志（只读、按更新时间降序，且补读跨窗父子会话链）
  try {
    const dirEnts = await readdir(brainDir, { withFileTypes: true });
    const withStats = [];
    for (const ent of dirEnts) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const logPath = join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = await lstat(logPath);
        if (st.isFile() && !st.isSymbolicLink()) withStats.push({ id: ent.name, logPath, mtimeMs: st.mtimeMs });
      } catch {}
    }
    withStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const recent = withStats.slice(0, maxAntigravityDirs);
    const parsedList = await Promise.all(recent.map(async item => {
      const lines = await readJsonlLinesBounded(item.logPath, 2_200_000, 1800);
      return parseAntigravityTranscript(lines, item.id);
    }));

    const byId = new Map(parsedList.map(p => [p.id, p]));
    const missingRelatedIds = [];
    const seenMissing = new Set();
    const queueMissing = rawId => {
      const cleanId = String(rawId || '').trim();
      if (!cleanId || byId.has(cleanId) || seenMissing.has(cleanId)) return;
      if (!UUID_ID_RE.test(cleanId)) return;
      seenMissing.add(cleanId);
      missingRelatedIds.push(cleanId);
    };
    for (const p of parsedList) {
      if (p.callerId) queueMissing(p.callerId);
      for (const ch of p.spawnedChildren || []) queueMissing(ch.childId);
    }

    let extraReadCount = 0;
    for (const relId of missingRelatedIds) {
      if (extraReadCount >= 24) break;
      const relLogPath = join(brainDir, relId, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = await lstat(relLogPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const lines = await readJsonlLinesBounded(relLogPath, 2_200_000, 1800);
        const parsedRel = parseAntigravityTranscript(lines, relId);
        byId.set(relId, parsedRel);
        parsedList.push(parsedRel);
        extraReadCount += 1;
      } catch {}
    }
    sourcesScanned.antigravity = parsedList.length;

    const childIds = new Set();
    for (const p of parsedList) {
      for (const ch of p.spawnedChildren) childIds.add(ch.childId);
    }
    for (const p of parsedList) {
      if (p.callerId && byId.has(p.callerId) && p.callerId !== p.id) {
        const parent = byId.get(p.callerId);
        if (!parent.spawnedChildren.some(ch => ch.childId === p.id)) {
          parent.spawnedChildren.push({
            childId: p.id,
            seq: 1,
            time: p.startedAt || parent.updatedAt,
            model: p.model || '',
            duty: p.duty || `派生子会话 ${p.id.slice(0, 6)}`,
            prompt: p.prompt || '',
          });
        }
        childIds.add(p.id);
      }
    }
    for (const p of parsedList) {
      if (childIds.has(p.id)) continue;
      if (p.spawnedChildren.length === 0 && p.steps < 3) continue;
      const fam = buildFamilyFromParsedSessions(p, byId);
      evaluateRepoMatch(fam);
      families.push(fam);
    }
  } catch {}
}

export async function scanClaudeFamilies({ claudeDir, root, rootName, repoNames, evaluateRepoMatch, families, sourcesScanned }) {
  // 2. 扫描 Claude Code 项目会话与 subagents 目录（有界只读，支持单会话 >= 3 步）
  try {
    const projDirs = await readdir(claudeDir, { withFileTypes: true });
    const candFiles = [];
    for (const pd of projDirs.slice(0, 60)) {
      if (!pd.isDirectory()) continue;
      const pAbs = join(claudeDir, pd.name);
      let files = [];
      try { files = await readdir(pAbs, { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        try {
          const st = await lstat(join(pAbs, f.name));
          if (!st.isFile() || st.isSymbolicLink()) continue;
          const subDir = join(pAbs, basename(f.name, '.jsonl'), 'subagents');
          let hasSub = false;
          try { hasSub = (await lstat(subDir)).isDirectory(); } catch {}
          candFiles.push({ proj: pd.name, id: basename(f.name, '.jsonl'), abs: join(pAbs, f.name), dir: subDir, hasSub, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    candFiles.sort((a, b) => (a.hasSub !== b.hasSub ? (a.hasSub ? -1 : 1) : b.mtimeMs - a.mtimeMs));
    for (const cf of candFiles.slice(0, 16)) {
      const lines = await readJsonlLinesBounded(cf.abs, 1_000_000, 800);
      const subMap = new Map();
      try {
        const subEnts = await readdir(cf.dir, { withFileTypes: true });
        for (const se of subEnts.slice(0, 12)) {
          if (se.isFile() && se.name.endsWith('.jsonl')) {
            subMap.set(basename(se.name, '.jsonl'), await readJsonlLinesBounded(join(cf.dir, se.name), 500_000, 400));
          }
        }
      } catch {}
      sourcesScanned.claude += 1;
      const fam = parseClaudeSessionJsonl(lines, cf.id, subMap);
      evaluateRepoMatch(fam, fam._rawCwd, fam._workspaceRoot || fam.workspaceRoot || '');
      if (!fam.repoMatched && !fam._rawCwd && !fam.workspaceRoot) {
        const projHit = [...repoNames].find(rn => cf.proj.endsWith(rn.replace(/[/.]/g, '-')) || cf.proj.includes(rn));
        if (projHit) {
          if (!fam.repoHint) fam.repoHint = projHit;
          const isCur = projHit === rootName || projHit === basename(root);
          fam.repoMatched = isCur;
          fam._matchedCurrentRoot = isCur;
          fam.belongsToCurrentRepo = isCur;
          fam.repoScope = isCur ? 'current_repo' : 'other_repo';
        }
      }
      if (fam.agents.length > 1 || fam.delegations.length > 0 || (fam.agents[0]?.steps || 0) >= 3) {
        families.push(fam);
      }
    }
  } catch {}
}

export async function scanCodexFamilies({ codexDir, evaluateRepoMatch, families, sourcesScanned }) {
  // 3. 扫描 Codex 最近会话日志并关联 parent_thread_id / spawned（有界只读，支持单线程 >= 3 步）
  try {
    const codexFiles = [];
    const walkCodex = async (dir, depth = 0) => {
      if (depth > 3 || codexFiles.length >= 48) return;
      let ents = [];
      try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => b.name.localeCompare(a.name));
      for (const e of ents) {
        const full = join(dir, e.name);
        if (e.isDirectory()) await walkCodex(full, depth + 1);
        else if (e.isFile() && e.name.endsWith('.jsonl')) {
          try {
            const st = await lstat(full);
            if (st.isFile() && !st.isSymbolicLink()) codexFiles.push({ abs: full, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    };
    await walkCodex(codexDir);
    codexFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const parsedCodex = await Promise.all(codexFiles.slice(0, 30).map(async f => parseCodexSessionJsonl(await readJsonlLinesBounded(f.abs, 800_000, 400), basename(f.abs, '.jsonl'))));
    sourcesScanned.codex = parsedCodex.length;
    const codexById = new Map(parsedCodex.map(c => [c.id, c]));
    const codexChildren = new Map();
    for (const c of parsedCodex) {
      if (c.parentId) {
        if (!codexChildren.has(c.parentId)) codexChildren.set(c.parentId, []);
        codexChildren.get(c.parentId).push(c);
      }
    }
    const buildCodexFamily = (rootInfo, kids) => {
      const agents = [{
        id: rootInfo.id,
        parentId: null,
        depth: 0,
        name: rootInfo.duty,
        role: 'coordinator',
        roleShort: '主控',
        hueIndex: 0,
        model: rootInfo.model || 'codex',
        status: 'completed',
        startedAt: rootInfo.startedAt,
        updatedAt: rootInfo.updatedAt,
        durationMs: rootInfo.durationMs || 0,
        steps: rootInfo.steps || 0,
        tokens: { input: 0, cacheRead: 0, output: 0, total: rootInfo.totalTokens || 0 },
        occupancyTokens: rootInfo.occupancyTokens ?? 0,
        latestTurnUsage: rootInfo.latestTurnUsage || null,
        contextWindowTokens: rootInfo.contextWindowTokens ?? null,
        writePaths: Array.isArray(rootInfo.writePaths) ? [...rootInfo.writePaths] : [],
        loadPercent: 0,
        duty: rootInfo.duty,
        prompt: rootInfo.prompt || '',
        executionMode: 'Codex 主线程',
      }];
      const delegations = [];
      const events = [];
      const mergedHints = new Set(rootInfo.workspaceHints || []);
      kids.forEach((k, i) => {
        for (const h of k.workspaceHints || []) mergedHints.add(h);
        const kName = k.agentNickname ? `${k.agentNickname} | ${k.duty}` : k.duty;
        agents.push({
          id: k.id,
          parentId: rootInfo.id,
          depth: 1,
          name: kName,
          role: 'subagent',
          roleShort: inferRoleBadge(kName, false, /review|audit|审阅|复核/i.test(kName)),
          hueIndex: (i + 1) % 8,
          model: k.model,
          status: 'completed',
          startedAt: k.startedAt,
          updatedAt: k.updatedAt,
          durationMs: k.durationMs,
          steps: k.steps,
          tokens: { input: 0, cacheRead: 0, output: 0, total: k.totalTokens },
          occupancyTokens: k.occupancyTokens ?? 0,
          latestTurnUsage: k.latestTurnUsage || null,
          contextWindowTokens: k.contextWindowTokens ?? null,
          writePaths: Array.isArray(k.writePaths) ? [...k.writePaths] : [],
          loadPercent: 0,
          duty: kName,
          prompt: k.prompt,
          executionMode: 'Codex 派生线程',
        });
        delegations.push({ id: `cx-del-${k.id}`, seq: i + 1, time: k.startedAt, from: rootInfo.id, to: k.id, label: kName, mode: 'subagent', status: 'completed', prompt: k.prompt });
        events.push({ id: `cx-ev-${k.id}`, seq: i + 1, time: k.startedAt, kind: 'delegation', kindLabel: '子会话委派', from: rootInfo.id, to: k.id, duty: kName, executionMode: 'Codex 派生线程', summary: kName, body: k.prompt, note: '来自 Codex 会话 thread_spawn / parent_thread_id 树归并。' });
      });
      if (kids.length === 0 && (rootInfo.spawned || []).length > 0) {
        rootInfo.spawned.forEach((sp, i) => {
          const spId = `${rootInfo.id}-spawn-${i + 1}`;
          let spLabel = `Codex 派生子线程 #${i + 1}`;
          try {
            const parsedArgs = JSON.parse(sp.rawArgs || '{}');
            if (parsedArgs.message || parsedArgs.prompt) spLabel = summarizeDutyFromPrompt(parsedArgs.message || parsedArgs.prompt, spLabel);
          } catch {}
          agents.push({
            id: spId,
            parentId: rootInfo.id,
            depth: 1,
            name: spLabel,
            role: 'subagent',
            roleShort: inferRoleBadge(spLabel, false, false),
            hueIndex: (i + 1) % 8,
            model: rootInfo.model || 'codex',
            status: 'completed',
            startedAt: sp.time || rootInfo.startedAt,
            updatedAt: sp.time || rootInfo.updatedAt,
            durationMs: 0,
            steps: 1,
            tokens: { input: 0, cacheRead: 0, output: 0, total: 0 },
            occupancyTokens: 0,
            latestTurnUsage: null,
            contextWindowTokens: null,
            writePaths: [],
            loadPercent: 0,
            duty: spLabel,
            prompt: sp.rawArgs,
            executionMode: 'Codex 派生线程',
          });
          delegations.push({ id: `cx-del-sp-${i + 1}`, seq: sp.seq, time: sp.time, from: rootInfo.id, to: spId, label: spLabel, mode: 'subagent', status: 'completed', prompt: sp.rawArgs });
          events.push({ id: `cx-ev-sp-${i + 1}`, seq: sp.seq, time: sp.time, kind: 'delegation', kindLabel: '子会话委派', from: rootInfo.id, to: spId, duty: spLabel, executionMode: 'Codex 派生线程', summary: spLabel, body: sp.rawArgs, note: '来自 Codex 会话 spawn_agent 工具调用。' });
        });
      }
      const sumTok = agents.reduce((s, a) => s + a.tokens.total, 0);
      for (const a of agents) a.loadPercent = sumTok > 0 ? Number(((a.tokens.total / sumTok) * 100).toFixed(1)) : 0;
      const hint = rootInfo.workspaceHint || kids[0]?.workspaceHint || '';
      const rawCwd = rootInfo._rawCwd || kids.find(k => k._rawCwd)?._rawCwd || '';
      const fam = {
        id: `cx:${rootInfo.id}`,
        host: 'codex',
        title: rootInfo.duty,
        repoHint: hint,
        workspaceHints: [...mergedHints],
        startedAt: rootInfo.startedAt,
        updatedAt: rootInfo.updatedAt,
        summary: { totalAgents: agents.length, runningAgents: 0, totalDelegations: delegations.length, totalMessages: events.length, totalTokens: sumTok },
        agents,
        delegations,
        events,
      };
      evaluateRepoMatch(fam, rawCwd);
      families.push(fam);
    };
    const builtCodexRoots = new Set();
    for (const rootC of parsedCodex) {
      const kids = codexChildren.get(rootC.id) || [];
      if (rootC.parentId || (kids.length === 0 && rootC.spawned.length === 0 && (rootC.steps || 0) < 3)) continue;
      builtCodexRoots.add(rootC.id);
      buildCodexFamily(rootC, kids);
    }
    for (const [parentId, kids] of codexChildren.entries()) {
      if (builtCodexRoots.has(parentId) || codexById.has(parentId) || kids.length === 0) continue;
      const sortedKids = [...kids].sort((a, b) => Date.parse(a.startedAt || 0) - Date.parse(b.startedAt || 0));
      const latestKid = sortedKids[sortedKids.length - 1];
      buildCodexFamily({
        id: parentId,
        duty: `Codex 编队主线程 | ${kids[0].workspaceHint || parentId.slice(0, 8)}`,
        workspaceHint: kids.find(k => k.workspaceHint)?.workspaceHint || '',
        workspaceHints: [],
        _rawCwd: kids.find(k => k._rawCwd)?._rawCwd || '',
        model: sortedKids[0].model || 'codex',
        startedAt: sortedKids[0].startedAt,
        updatedAt: latestKid.updatedAt || latestKid.startedAt,
        steps: sortedKids.length,
        totalTokens: 0,
        occupancyTokens: 0,
        latestTurnUsage: null,
        contextWindowTokens: null,
        writePaths: [],
        spawned: [],
      }, sortedKids);
    }
  } catch {}
}

export async function scanKimiFamilies({ kimiDirs, evaluateRepoMatch, families, sourcesScanned }) {
  // 4. 轻量有界只读扫描 Kimi Code 会话（最多 12 个）
  try {
    const kimiCandidates = [];
    for (const kRoot of kimiDirs) {
      let wdEnts = [];
      try { wdEnts = await readdir(kRoot, { withFileTypes: true }); } catch { continue; }
      for (const wd of wdEnts) {
        if (!wd.isDirectory() || wd.name.startsWith('.')) continue;
        const wdAbs = join(kRoot, wd.name);
        try {
          const wdSt = await lstat(wdAbs);
          if (!wdSt.isDirectory() || wdSt.isSymbolicLink()) continue;
        } catch { continue; }
        let sessEnts = [];
        try { sessEnts = await readdir(wdAbs, { withFileTypes: true }); } catch { continue; }
        for (const se of sessEnts) {
          if (!se.isDirectory() || se.name.startsWith('.')) continue;
          const sessAbs = join(wdAbs, se.name);
          const statePath = join(sessAbs, 'state.json');
          const wirePath = join(sessAbs, 'agents', 'main', 'wire.jsonl');
          try {
            const st = await lstat(statePath);
            if (!st.isFile() || st.isSymbolicLink() || st.size > 512 * 1024) continue;
            kimiCandidates.push({ id: se.name, statePath, wirePath, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    }
    kimiCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const kc of kimiCandidates.slice(0, 12)) {
      try {
        const stateDoc = JSON.parse(await readFile(kc.statePath, 'utf8'));
        const wireLines = await readJsonlLinesBounded(kc.wirePath, 600_000, 500);
        sourcesScanned.kimi += 1;
        const fam = parseKimiSession(stateDoc, wireLines, kc.id);
        if ((fam.agents[0]?.steps || 0) < 3 && !fam.agents[0]?.prompt) continue;
        evaluateRepoMatch(fam, fam._rawCwd);
        families.push(fam);
      } catch {}
    }
  } catch {}
}

export async function scanLocalFleetSnapshots({ localFleetDir, rootName, evaluateRepoMatch, families, sourcesScanned }) {
  // 5. 读取本地 .skill-family-studio/fleet/*.json（支持外部或测试注入编队快照）
  try {
    const localEnts = await readdir(localFleetDir, { withFileTypes: true });
    for (const ent of localEnts) {
      if (!ent.name.endsWith('.json')) continue;
      const abs = join(localFleetDir, ent.name);
      if (SENSITIVE_PATH_RE.test(abs)) continue;
      let st;
      try { st = await lstat(abs); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FLEET_JSON_BYTES) continue;
      let fh;
      let rawText;
      try {
        fh = await open(abs, 'r');
        rawText = await readWindowUtf8(fh, 0, st.size);
      } catch {
        continue;
      } finally {
        await fh?.close().catch(() => {});
      }
      const doc = JSON.parse(rawText);
      if (doc && Array.isArray(doc.agents)) {
        sourcesScanned.local += 1;
        const localFam = {
          id: sanitizeFleetText(doc.id || basename(ent.name, '.json')),
          host: sanitizeFleetText(doc.host || 'local'),
          title: sanitizeFleetText(doc.title || basename(ent.name, '.json')),
          repoHint: sanitizeFleetText(doc.repoHint || rootName),
          startedAt: doc.startedAt || null,
          updatedAt: doc.updatedAt || null,
          summary: doc.summary || {
            totalAgents: doc.agents.length,
            runningAgents: doc.agents.filter(a => a.status === 'running').length,
            totalDelegations: (doc.delegations || []).length,
            totalMessages: (doc.events || []).length,
            totalTokens: doc.agents.reduce((s, a) => s + (a.tokens?.total || 0), 0),
          },
          agents: doc.agents.map(a => ({ ...a, name: sanitizeFleetText(a.name), duty: sanitizeFleetText(a.duty), prompt: sanitizeFleetText(a.prompt) })),
          delegations: (doc.delegations || []).map(d => ({ ...d, label: sanitizeFleetText(d.label), prompt: sanitizeFleetText(d.prompt) })),
          events: (doc.events || []).map(e => ({ ...e, summary: sanitizeFleetText(e.summary), body: sanitizeFleetText(e.body) })),
        };
        evaluateRepoMatch(localFam, doc.cwd || '', doc.workspaceRoot || '');
        families.push(localFam);
      }
    }
  } catch {}
}
