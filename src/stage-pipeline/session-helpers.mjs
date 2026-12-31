// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  computeDisambiguatedLabels,
  describeDocumentIdentity,
  extractPathDisambiguator,
} from '../human-semantic-summary.mjs';
import { sanitizePublicText, stripYamlFrontmatter } from '../markdown-render.mjs';
import { readUiState } from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { getHostCapability, listDrivableHostIds } from './environment.mjs';

export function buildExploratoryPrompt(messages, sampleText) {
  const historyLines = messages.slice(-6).map((m, i) => {
    const label = m.role === 'user' ? '用户' : '助手';
    return `${i + 1}. [${label}] ${m.content}${m.sampleText ? `\n   样例输入：${m.sampleText}` : ''}`;
  });
  return [
    '你正在协助用户于隔离沙箱中完成一次日常任务的探索试做（第 0 步探索对话）。',
    '请直接用自然、清晰的中文完成用户当前交代的任务并给出可直接验证的结果；如发现边界条件或异常点，请顺带简要指出。',
    sampleText ? `当前附带样例材料：\n${sampleText}` : '',
    '对话上下文：',
    ...historyLines,
  ].filter(Boolean).join('\n\n');
}

function syncMessagesAndTurns(rawTurns, rawMessages, { defaultHostId = 'claude-code', nowIso = new Date().toISOString() } = {}) {
  const safeHost = defaultHostId && defaultHostId !== 'mock-host' ? defaultHostId : 'claude-code';
  const turnsIn = Array.isArray(rawTurns) ? rawTurns : [];
  const msgsIn = Array.isArray(rawMessages) ? rawMessages : [];

  if (turnsIn.length > 0 && msgsIn.length === 0) {
    const derivedMessages = [];
    for (const turn of turnsIn) {
      if (!turn || typeof turn !== 'object') continue;
      if (typeof turn.prompt === 'string' && turn.prompt.trim()) {
        derivedMessages.push({
          role: 'user',
          content: turn.prompt,
          ...(turn.sampleText ? { sampleText: String(turn.sampleText) } : {}),
          ...(turn.turnIndex !== undefined ? { turnIndex: turn.turnIndex } : {}),
          ...(turn.runId ? { runId: turn.runId } : {}),
          ...(turn.turnId ? { turnId: turn.turnId } : {}),
          at: turn.at || nowIso,
        });
      }
      if (typeof turn.assistantText === 'string' && turn.assistantText.trim()) {
        derivedMessages.push({
          role: 'assistant',
          content: turn.assistantText,
          ...(turn.thoughtText ? { thoughtText: turn.thoughtText } : {}),
          hostId: turn.hostId || safeHost,
          ...(turn.turnIndex !== undefined ? { turnIndex: turn.turnIndex } : {}),
          ...(turn.runId ? { runId: turn.runId } : {}),
          ...(turn.turnId ? { turnId: turn.turnId } : {}),
          at: turn.finishedAt || turn.at || nowIso,
        });
      }
    }
    return { turns: turnsIn, messages: derivedMessages };
  }

  if (msgsIn.length > 0 && turnsIn.length === 0) {
    const derivedTurns = [];
    let turnIdx = 0;
    for (const msg of msgsIn) {
      if (!msg || typeof msg !== 'object') continue;
      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      if (role === 'user') {
        derivedTurns.push({
          turnIndex: turnIdx++,
          runId: msg.runId || `msg-turn-${turnIdx}`,
          ...(msg.turnId ? { turnId: msg.turnId } : {}),
          hostId: msg.hostId || safeHost,
          track: safeHost === 'deepseek-harness'
            ? 'acp_native'
            : 'jsonl_stream',
          prompt: String(msg.content ?? ''),
          ...(msg.sampleText ? { sampleText: String(msg.sampleText) } : {}),
          thoughtText: '',
          assistantText: '',
          fileDiffs: [],
          planItems: [],
          usage: null,
          stopReason: 'end_turn',
          aborted: false,
          at: msg.at || nowIso,
        });
      } else {
        const lastTurn = derivedTurns[derivedTurns.length - 1];
        if (lastTurn && !lastTurn.assistantText) {
          lastTurn.assistantText = String(msg.content ?? '');
          if (msg.thoughtText) lastTurn.thoughtText = String(msg.thoughtText);
          if (msg.hostId && msg.hostId !== 'mock-host') lastTurn.hostId = msg.hostId;
          if (!lastTurn.turnId && msg.turnId) lastTurn.turnId = msg.turnId;
          lastTurn.finishedAt = msg.at || nowIso;
        } else {
          derivedTurns.push({
            turnIndex: turnIdx++,
            runId: msg.runId || `msg-turn-${turnIdx}`,
            ...(msg.turnId ? { turnId: msg.turnId } : {}),
            hostId: (msg.hostId && msg.hostId !== 'mock-host') ? msg.hostId : safeHost,
            track: safeHost === 'deepseek-harness' ? 'acp_native' : 'jsonl_stream',
            prompt: '',
            thoughtText: msg.thoughtText ? String(msg.thoughtText) : '',
            assistantText: String(msg.content ?? ''),
            fileDiffs: [],
            planItems: [],
            usage: null,
            stopReason: 'end_turn',
            aborted: false,
            at: msg.at || nowIso,
            finishedAt: msg.at || nowIso,
          });
        }
      }
    }
    return { turns: derivedTurns, messages: msgsIn };
  }

  return { turns: turnsIn, messages: msgsIn };
}


export const EXPLORE_CANONICAL_HOST_IDS = Object.freeze([
  'antigravity',
  'claude-code',
  'codex',
  'workbuddy',
  'qoder',
  'kimi-code',
  'deepseek-harness',
]);

export const EXPLORE_STREAM_EVENT_TYPES = Object.freeze([
  'thought_delta',
  'message_delta',
  'message_reset',
  'tool_call',
  'tool_call_update',
  'file_diff',
  'plan_update',
  'permission_denied',
  'turn_complete',
]);

const EXPLORE_HOST_ALIASES = new Map([
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['claude', 'claude-code'],
  ['claude-code', 'claude-code'],
  ['codex', 'codex'],
  ['workbuddy', 'workbuddy'],
  ['qoder', 'qoder'],
  ['kimi', 'kimi-code'],
  ['kimi-code', 'kimi-code'],
  ['dsh', 'deepseek-harness'],
  ['deepseek-harness', 'deepseek-harness'],
]);

export const DEFAULT_EXPLORE_CONTEXT_WINDOW_MAP = Object.freeze({
  antigravity: 1000000,
  'claude-code': 200000,
  codex: 200000,
  workbuddy: 128000,
  qoder: 128000,
  'kimi-code': 262144,
  'deepseek-harness': 128000,
});

const EXCLUDED_MENTION_DIRS = new Set([
  '.git',
  'node_modules',
  '.skill-family-studio',
  'runtime',
  'private-samples',
  'eval-vault',
  'appdata',
  'build-env',
  'dist',
  '.cache',
  '.runs',
  '.worktrees',
]);

const SECRET_MENTION_FILE_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i,
];

export function scrubStreamSecretAndPaths(text, wsCanonical = '', extraSecrets = [], endpointTier = 'public_cloud') {
  let out = String(text ?? '');
  if (wsCanonical) {
    const normWs = wsCanonical.replace(/\\/g, '/');
    out = out.replaceAll(wsCanonical, '.').replaceAll(normWs, '.');
  }
  out = maskSensitiveLiterals(out, { extraSecrets, endpointTier });
  out = out
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, '$1[REDACTED_TOKEN]');
  return sanitizePublicText(out);
}

/**
 * 归一化探索会话宿主标识（claude -> claude-code，kimi -> kimi-code）。
 */
export function normalizeExploreHostId(rawHostId, { allowAuto = true, allowDeepseekHarness = true } = {}) {
  const key = String(rawHostId ?? '').trim().toLowerCase();
  if (!key || (key === 'auto' && allowAuto)) {
    return key || 'auto';
  }
  const mapped = EXPLORE_HOST_ALIASES.get(key) || null;
  if (!mapped || (mapped === 'deepseek-harness' && !allowDeepseekHarness)) {
    throw Object.assign(
      new Error(`不支持的智能体宿主标识：${String(rawHostId ?? '')}`),
      { statusCode: 400, code: 'UNSUPPORTED_HOST_ID' },
    );
  }
  return mapped;
}

function isSecretMentionFileName(fileName) {
  return SECRET_MENTION_FILE_PATTERNS.some(re => re.test(fileName));
}

/**
 * @ 文件与业务对象安全联想（跳过 .git/node_modules/.env/private-samples/eval-vault/软链）。
 */
export async function listExploreMentions({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  catalog = null,
  q = '',
  limit = 20,
} = {}) {
  const rootReal = await realpath(resolve(workspaceRoot)).catch(() => resolve(workspaceRoot));
  const maxItems = Math.max(1, Math.min(50, Number.parseInt(limit ?? 20, 10) || 20));
  const query = String(q ?? '').trim().toLowerCase();
  const candidates = [];

  async function extractQuickMdHeading(absFile, sizeBytes) {
    if (sizeBytes > 256 * 1024) return '';
    try {
      const raw = await readFile(absFile, 'utf8');
      const head = raw.slice(0, 4096);
      const { frontmatterRaw, body } = stripYamlFrontmatter(head);
      if (frontmatterRaw) {
        const tm = /^title\s*:\s*(.+)$/im.exec(frontmatterRaw);
        if (tm && tm[1].trim()) return tm[1].trim().replace(/^["']|["']$/g, '');
      }
      for (const ln of body.split(/\r?\n/)) {
        const t = ln.trim();
        if (t.startsWith('# ')) return t.slice(2).replace(/`/g, '').trim();
      }
    } catch {}
    return '';
  }

  async function walkDir(dirPath, depth = 0) {
    if (depth > 5 || candidates.length >= 400) return;
    const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (candidates.length >= 400) break;
      const name = ent.name;
      if (EXCLUDED_MENTION_DIRS.has(name)) continue;
      if (isSecretMentionFileName(name)) continue;
      const abs = join(dirPath, name);
      let st;
      try {
        st = await lstat(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue; // 严格拒绝软链
      const rel = relative(rootReal, abs).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..')) continue;
      if (st.isDirectory()) {
        await walkDir(abs, depth + 1);
      } else if (st.isFile()) {
        const isMd = /\.(?:md|mdx)$/i.test(name);
        const rawHeading = isMd ? await extractQuickMdHeading(abs, st.size) : '';
        const docInfo = describeDocumentIdentity(rel, rawHeading);
        candidates.push({
          kind: 'file',
          id: `file:${rel}`,
          label: docInfo.title || basename(rel),
          displayTitle: docInfo.title || basename(rel),
          kindLabel: docInfo.kindLabel,
          relPath: rel,
          badge: docInfo.kindLabel || '工作区文件',
        });
      }
    }
  }

  await walkDir(rootReal, 0);

  const fileCandidates = candidates.filter(c => c.kind === 'file');
  const disambigList = computeDisambiguatedLabels(fileCandidates, {
    getTitle: c => c.displayTitle || c.label,
    getId: c => c.relPath,
    getContextHint: c => extractPathDisambiguator(c.relPath, c.relPath),
  });
  fileCandidates.forEach((c, idx) => {
    const d = disambigList[idx];
    if (d) {
      c.isColliding = d.isColliding;
      c.disambigSuffix = d.disambigSuffix;
      c.fullLabel = d.fullLabel;
    }
  });

  const uiRead = await readUiState({ workspaceRoot: rootReal, homeDir, runtimeBaseDir }).catch(() => null);
  const slices = uiRead?.state?.wizardBySlice || {};
  for (const [sid, slice] of Object.entries(slices)) {
    candidates.push({
      kind: 'slice',
      id: `slice:${sid}`,
      label: slice?.displayName || sid,
      relPath: sid,
      badge: slice?.verifiedReleaseId ? '已发布切片' : '在研切片',
    });
  }

  for (const repo of catalog?.repos || []) {
    if (!repo?.id) continue;
    candidates.push({
      kind: 'artifact',
      id: `repo:${repo.id}`,
      label: repo.title || repo.id,
      relPath: repo.relPath || repo.id,
      badge: '受管项目',
    });
  }

  const seen = new Set();
  const filtered = [];
  for (const item of candidates) {
    if (seen.has(item.id)) continue;
    if (query) {
      const hay = `${item.label} ${item.relPath} ${item.id} ${item.badge}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    seen.add(item.id);
    filtered.push(item);
    if (filtered.length >= maxItems) break;
  }

  return {
    ok: true,
    items: filtered,
    totalMatched: filtered.length,
    limit: maxItems,
  };
}

export const VALID_SESSION_ROLES = new Set(['primary', 'review', 'explore']);
const VALID_ANCHOR_KINDS = new Set(['artifact', 'stage', 'return_sample']);

export function normalizeSessionAnchor(rawAnchor) {
  if (!rawAnchor || typeof rawAnchor !== 'object' || Array.isArray(rawAnchor)) return null;
  const uid = String(rawAnchor.uid ?? rawAnchor.id ?? '').trim().slice(0, 260);
  if (!uid || uid.includes('\0')) return null;
  const rawKind = String(rawAnchor.kind ?? 'artifact').trim().toLowerCase();
  const kind = VALID_ANCHOR_KINDS.has(rawKind) ? rawKind : 'artifact';
  return { kind, uid };
}

/**
 * 确定性提取锚定制品的 10 至 15 行上下游图谱关联摘要（零 LLM 调用，供首轮或锚定轮注入）。
 */
function stripArtifactUidTypePrefix(rawUid) {
  return String(rawUid || '')
    .trim()
    .replace(/^(?:requirement|user_story|feature|scenario|decision|design|spec|cli_contract|data_contract|agent_skill|skill_test_plan):/i, '')
    .trim();
}

async function collectRepoArtifactSummaries(absRoot) {
  const artifactsDir = join(absRoot, 'artifacts');
  const collectedDocs = [];
  const walkArtifacts = async (dirAbs, depth = 0) => {
    if (depth > 4 || collectedDocs.length >= 200) return;
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = join(dirAbs, ent.name);
      if (ent.isDirectory()) {
        await walkArtifacts(full, depth + 1);
      } else if (ent.isFile() && /\.(?:md|ya?ml)$/i.test(ent.name)) {
        const rel = relative(absRoot, full).split(sep).join('/');
        try {
          const text = await readFile(full, 'utf8');
          const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
          let fm = {};
          if (fmMatch) {
            try { fm = parseYaml(fmMatch[1]) || {}; } catch {}
          }
          const docId = String(fm.id || basename(ent.name, ent.name.slice(ent.name.lastIndexOf('.')))).trim();
          const title = String(fm.title || '').trim();
          const refs = new Set();
          for (const key of [
            'related_requirements',
            'related_features',
            'related_scenarios',
            'related_design_docs',
            'related_specs',
            'related_stories',
            'related_decisions',
            'related_skills',
            'related_tests',
            'related_cli_contracts',
            'related_data_contracts',
            'carried_into',
            'parent_requirement',
            'upstream',
            'derived_from',
            'implements',
            'parent',
          ]) {
            const val = fm[key];
            if (typeof val === 'string' && val.trim()) refs.add(val.trim());
            else if (Array.isArray(val)) {
              for (const item of val) {
                if (typeof item === 'string' && item.trim()) refs.add(item.trim());
              }
            }
          }
          collectedDocs.push({
            id: docId,
            type: String(fm.type || '').trim() || 'artifact',
            title,
            status: String(fm.status || '').trim() || 'active',
            relPath: rel,
            refs: [...refs],
            textSample: text.slice(0, 4000),
          });
        } catch {}
      }
    }
  };
  await walkArtifacts(artifactsDir);
  return { artifactsDir, collectedDocs };
}

function findMatchingArtifactDoc(collectedDocs, anchorUid) {
  const cleanUid = String(anchorUid ?? '').trim();
  const bareUid = stripArtifactUidTypePrefix(cleanUid);
  return collectedDocs.find(
    d => d.id === cleanUid
      || (bareUid && d.id === bareUid)
      || d.relPath === cleanUid
      || (bareUid && d.relPath === bareUid)
      || basename(d.relPath) === cleanUid
      || (bareUid && basename(d.relPath) === bareUid),
  ) || null;
}

export async function buildDeterministicArtifactContextSummary({
  repoRoot,
  anchorUid,
  maxLines = 15,
} = {}) {
  const cleanUid = String(anchorUid ?? '').trim();
  const cappedMax = Math.max(10, Math.min(15, Number(maxLines) || 15));
  if (!repoRoot || !cleanUid) {
    return { ok: false, anchorUid: cleanUid || null, lines: [], summaryText: '', upstreamIds: [], downstreamIds: [], anchorPath: null };
  }
  const absRoot = await realpath(resolve(String(repoRoot))).catch(() => resolve(String(repoRoot)));
  const { artifactsDir, collectedDocs } = await collectRepoArtifactSummaries(absRoot);

  let lockStatus = '未检测到 traceability-version-lock.json';
  const lockFile = join(artifactsDir, 'traceability-version-lock.json');
  try {
    const st = await lstat(lockFile);
    if (st.isFile() && !st.isSymbolicLink()) {
      const lockParsed = JSON.parse(await readFile(lockFile, 'utf8'));
      const nodeCount = lockParsed?.nodes ? Object.keys(lockParsed.nodes).length : (Array.isArray(lockParsed?.artifacts) ? lockParsed.artifacts.length : 0);
      lockStatus = `已存在版本锁（记录条目 ${nodeCount}）`;
    }
  } catch {}

  const hasGraphConfig = existsSync(join(absRoot, 'artifact-graph.config.yaml'));
  const bareUid = stripArtifactUidTypePrefix(cleanUid);
  const anchorDoc = findMatchingArtifactDoc(collectedDocs, cleanUid);

  const upstreamIds = anchorDoc ? [...anchorDoc.refs] : [];
  const downstreamDocs = collectedDocs.filter(
    d => d.id !== (anchorDoc?.id || bareUid || cleanUid)
      && (
        d.refs.includes(cleanUid)
        || (bareUid && d.refs.includes(bareUid))
        || (anchorDoc && d.refs.includes(anchorDoc.id))
        || d.textSample.includes(bareUid || cleanUid)
      ),
  );
  const downstreamIds = [...new Set(downstreamDocs.map(d => d.id))];

  const lines = [
    `[制品图谱上下游确定性摘要 | 锚点：${cleanUid}]`,
    `工作区图谱配置：${hasGraphConfig ? 'artifact-graph.config.yaml 已就绪' : '未配置 artifact-graph.config.yaml'}`,
    `版本锁状态：${lockStatus}`,
    `锚点文件：${anchorDoc ? `${anchorDoc.relPath}（${anchorDoc.title || anchorDoc.id}，状态=${anchorDoc.status}）` : '仓内暂未定位到同名制品文件'}`,
    `上游依赖数量：${upstreamIds.length}`,
    ...(upstreamIds.length > 0
      ? upstreamIds.slice(0, 4).map(uid => {
          const hit = findMatchingArtifactDoc(collectedDocs, uid);
          return `  - 上游 ${uid}${hit ? ` (${hit.relPath}${hit.title ? ` / ${hit.title}` : ''})` : ''}`;
        })
      : ['  - 上游：无显式声明上游依赖']),
    `下游受影响数量：${downstreamIds.length}`,
    ...(downstreamIds.length > 0
      ? downstreamIds.slice(0, 4).map(uid => {
          const hit = findMatchingArtifactDoc(collectedDocs, uid);
          return `  - 下游 ${uid}${hit ? ` (${hit.relPath}${hit.title ? ` / ${hit.title}` : ''})` : ''}`;
        })
      : ['  - 下游：暂未检出引用本锚点的下游制品']),
    `同仓已扫描制品总数：${collectedDocs.length}`,
    '约束提醒：修改本锚定制品时请同步核对上述上下游契约一致性，禁止直接改写派生锁文件。',
  ];

  // 保证输出行数控制在 10..maxLines 区间内
  while (lines.length < 10) {
    lines.push(`图谱参考提示 ${lines.length - 8}：如需查看全文请直接读取锚点文件及关联路径。`);
  }
  const boundedLines = lines.slice(0, cappedMax);

  return {
    ok: true,
    anchorUid: cleanUid,
    anchorPath: anchorDoc?.relPath || null,
    upstreamIds,
    downstreamIds,
    lineCount: boundedLines.length,
    lines: boundedLines,
    summaryText: `${boundedLines.join('\n')}\n`,
  };
}

/**
 * 为只读/受控制品探索回合准备紧凑的锚点全文摘录与仓内既有制品 ID 清单，
 * 避免 CLI 因缺少前置上下文而盲目派生慢子代理或越界读取工作区外文件。
 */
export async function buildAnchorArtifactPromptContext({
  repoRoot,
  anchorUid,
  maxBodyChars = 1800,
} = {}) {
  const cleanUid = String(anchorUid ?? '').trim();
  if (!repoRoot || !cleanUid) return '';
  const absRoot = await realpath(resolve(String(repoRoot))).catch(() => resolve(String(repoRoot)));
  const { collectedDocs } = await collectRepoArtifactSummaries(absRoot);
  if (collectedDocs.length === 0) return '';

  const anchorDoc = findMatchingArtifactDoc(collectedDocs, cleanUid);
  const byType = new Map();
  for (const doc of collectedDocs) {
    const k = doc.type || 'artifact';
    if (!byType.has(k)) byType.set(k, []);
    const arr = byType.get(k);
    if (arr.length < 18) {
      arr.push(`${doc.id}${doc.relPath ? `(${doc.relPath})` : ''}`);
    }
  }
  const inventoryLines = [...byType.entries()]
    .slice(0, 10)
    .map(([typeKey, entries]) => `- ${typeKey}: ${entries.join(', ')}`);

  const sections = [];
  if (anchorDoc?.textSample) {
    const safeSample = sanitizePublicText(anchorDoc.textSample).slice(0, maxBodyChars).trim();
    sections.push(
      `【锚定制品当前正文 (${anchorDoc.relPath})】`,
      safeSample,
    );
  }
  if (inventoryLines.length > 0) {
    sections.push('【当前仓库已有制品索引（只读上下文，可直接引用现有 ID）】', ...inventoryLines);
  }
  return sections.join('\n');
}

/**
 * 异构独立审阅可用性评估（单宿主诚实降级）：
 * - 若本机可用可驱动 CLI 池 <= 1，显式标 selfReviewOnly: true、independentReviewEligible: false，
 *   严禁将同模型自审计入正式发布独立审阅凭证；
 * - 若 >= 2 且审阅宿主异于主实现宿主，方可标 independentReviewEligible: true。
 */
export function evaluateHeterogeneousReviewEligibility({
  availableHosts = [],
  primaryHostId = null,
  reviewerHostId = null,
} = {}) {
  const drivableSet = new Set(listDrivableHostIds());
  const readyDrivable = [];
  const seen = new Set();
  for (const raw of Array.isArray(availableHosts) ? availableHosts : []) {
    const rawId = typeof raw === 'string' ? raw : (raw?.hostId || raw?.id || '');
    const cap = getHostCapability(rawId);
    if (!cap || !cap.drivable || !drivableSet.has(cap.hostId)) continue;
    const isReady = typeof raw === 'string'
      ? true
      : (raw.available !== false && raw.runtimeReady !== false);
    if (!isReady || seen.has(cap.hostId)) continue;
    seen.add(cap.hostId);
    readyDrivable.push(cap.hostId);
  }

  const normPrimary = primaryHostId ? (getHostCapability(primaryHostId)?.hostId || null) : (readyDrivable[0] || null);
  const normReviewer = reviewerHostId ? (getHostCapability(reviewerHostId)?.hostId || null) : null;

  if (readyDrivable.length <= 1) {
    return {
      selfReviewOnly: true,
      independentReviewEligible: false,
      label: '同模型自审（非异构独立审阅）',
      reason: readyDrivable.length === 0
        ? '当前无可用可驱动 CLI 宿主，无法执行独立审阅。'
        : `当前可用可驱动 CLI 宿主池仅有 1 个（${readyDrivable[0]}），仅可执行同模型自审，不得计入正式独立审阅凭证。`,
      primaryHostId: normPrimary,
      reviewerHostId: normReviewer || readyDrivable[0] || normPrimary,
      recommendedReviewerHostId: readyDrivable[0] || normPrimary,
      availableDrivableHosts: readyDrivable,
    };
  }

  const altReviewer = readyDrivable.find(h => h !== normPrimary) || readyDrivable[0];
  const effectiveReviewer = normReviewer || altReviewer;
  const isSameHost = Boolean(normPrimary && effectiveReviewer && effectiveReviewer === normPrimary);

  return {
    selfReviewOnly: isSameHost,
    independentReviewEligible: !isSameHost,
    label: isSameHost ? '同模型自审（非异构独立审阅）' : '异构独立审阅就绪',
    reason: isSameHost
      ? `指定的审阅宿主（${effectiveReviewer}）与主实现宿主相同，属于同模型自审，不得计入正式独立审阅凭证。`
      : `主实现宿主（${normPrimary}）与独立审阅宿主（${effectiveReviewer}）异构隔离，可计入正式独立审阅凭证。`,
    primaryHostId: normPrimary,
    reviewerHostId: effectiveReviewer,
    recommendedReviewerHostId: altReviewer,
    availableDrivableHosts: readyDrivable,
  };
}

export function normalizeExploreSessionRecord(raw, { safeSessionId = null, rootDigest = '', defaultHostId = 'claude-code', storageRoot = null, stripClarifyDraft = false } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const resolvedSessionId = safeSessionId || (typeof src.sessionId === 'string' && src.sessionId.trim() ? src.sessionId.trim() : 'session');
  const nowIso = new Date().toISOString();

  let safeDefaultHost = 'claude-code';
  if (defaultHostId && String(defaultHostId).trim().toLowerCase() !== 'mock-host') {
    try {
      safeDefaultHost = normalizeExploreHostId(defaultHostId, { allowAuto: false, allowDeepseekHarness: true });
    } catch {
      safeDefaultHost = 'claude-code';
    }
  }
  let normalizedHostId = safeDefaultHost;
  if (typeof src.hostId === 'string' && src.hostId.trim() && src.hostId.trim().toLowerCase() !== 'mock-host') {
    try {
      normalizedHostId = normalizeExploreHostId(src.hostId, { allowAuto: false, allowDeepseekHarness: true });
    } catch {
      normalizedHostId = safeDefaultHost;
    }
  }

  const synced = syncMessagesAndTurns(src.turns, src.messages, {
    defaultHostId: normalizedHostId,
    nowIso,
  });
  const normalizedTurns = synced.turns.map(t => ({
    ...t,
    dispatchTier: t.dispatchTier === 'think'
      ? 'think'
      : (t.dispatchTier === 'exec'
        ? 'exec'
        : (t.toolProfile === 'readonly' || t.permissionMode === 'readonly' ? 'think' : 'exec')),
    txnId: typeof t.txnId === 'string' && t.txnId.trim() ? t.txnId.trim() : null,
    ...(typeof t.parentTxnId === 'string' && t.parentTxnId.trim() ? { parentTxnId: t.parentTxnId.trim() } : {}),
  }));

  const rawRole = typeof src.role === 'string' ? src.role.trim().toLowerCase() : 'explore';
  const role = VALID_SESSION_ROLES.has(rawRole) ? rawRole : 'explore';
  const sliceTrack = typeof src.sliceTrack === 'string' && src.sliceTrack.trim()
    ? src.sliceTrack.trim().slice(0, 64)
    : null;
  const anchor = normalizeSessionAnchor(src.anchor);
  const hostSessionId = typeof src.hostSessionId === 'string' && src.hostSessionId.trim()
    ? src.hostSessionId.trim()
    : null;
  const hostBound = Boolean(src.hostBound === true || hostSessionId || normalizedTurns.length > 0);

  return {
    schemaVersion: 2,
    sessionId: resolvedSessionId,
    repoId: typeof src.repoId === 'string' && src.repoId.trim() ? src.repoId.trim().slice(0, 160) : null,
    rootDigest: String(src.rootDigest || rootDigest || ''),
    storageRoot: typeof src.storageRoot === 'string' && src.storageRoot.trim()
      ? src.storageRoot.trim()
      : (storageRoot ? String(storageRoot) : null),
    hostId: normalizedHostId,
    hostBound,
    hostSessionId,
    ...(typeof src.modelId === 'string' && src.modelId.trim() ? { modelId: src.modelId.trim().slice(0, 120) } : {}),
    ...(typeof src.modelFamily === 'string' && src.modelFamily.trim() ? { modelFamily: src.modelFamily.trim().slice(0, 64) } : {}),
    role,
    sliceTrack,
    anchor,
    ...(Array.isArray(src.anchorHistory) && src.anchorHistory.length > 0 ? { anchorHistory: src.anchorHistory } : {}),
    parentSessionId: typeof src.parentSessionId === 'string' && src.parentSessionId.trim() ? src.parentSessionId.trim() : null,
    forkedFromSessionId: typeof src.forkedFromSessionId === 'string' && src.forkedFromSessionId.trim() ? src.forkedFromSessionId.trim() : null,
    forkedAtTurnIndex: Number.isInteger(src.forkedAtTurnIndex) ? src.forkedAtTurnIndex : null,
    pendingForkFromHostSessionId: typeof src.pendingForkFromHostSessionId === 'string' && src.pendingForkFromHostSessionId.trim()
      ? src.pendingForkFromHostSessionId.trim()
      : null,
    checkpointPrefix: typeof src.checkpointPrefix === 'string' ? src.checkpointPrefix : '',
    ...(typeof src.adoptionMode === 'string' && src.adoptionMode.trim() ? { adoptionMode: src.adoptionMode.trim() } : {}),
    ...(src.handoffSource && typeof src.handoffSource === 'object' ? { handoffSource: src.handoffSource } : {}),
    title: typeof src.title === 'string' ? src.title.slice(0, 120) : '',
    turns: normalizedTurns,
    messages: synced.messages,
    clarifyTreeDraft: stripClarifyDraft
      ? null
      : (src.clarifyTreeDraft && typeof src.clarifyTreeDraft === 'object' && !Array.isArray(src.clarifyTreeDraft)
          ? src.clarifyTreeDraft
          : null),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : nowIso,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : nowIso,
  };
}

export function buildExploreCheckpointPrefix(turns, extraSecrets = [], endpointTier = 'public_cloud') {
  if (!Array.isArray(turns) || turns.length === 0) return '';
  const maskOpts = { extraSecrets, endpointTier };
  const lines = ['[已分叉前序会话摘要]'];
  for (const turn of turns.slice(-8)) {
    const cleanPrompt = maskSensitiveLiterals(String(turn.prompt || ''), maskOpts).slice(0, 300);
    lines.push(`Turn ${turn.turnIndex} 用户: ${cleanPrompt}`);
    if (turn.assistantText) {
      const cleanReply = maskSensitiveLiterals(String(turn.assistantText), maskOpts).slice(0, 500);
      lines.push(`Turn ${turn.turnIndex} 助手: ${cleanReply}`);
    }
  }
  return maskSensitiveLiterals(`${lines.join('\n')}\n\n`, maskOpts);
}

export async function fallbackTerminateProcHandle(procHandle, graceMs = 1500) {
  if (!procHandle) return true;
  if (typeof procHandle.terminate === 'function') {
    await procHandle.terminate(graceMs).catch(() => {});
    return true;
  }
  const pid = Number(procHandle.pid);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    if (process.platform === 'win32') {
      const { execFile } = await import('node:child_process');
      await new Promise(done => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => done()));
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try { process.kill(pid, 'SIGTERM'); } catch {}
      }
      await new Promise(r => setTimeout(r, Math.min(200, graceMs)));
      let alive = false;
      try { process.kill(-pid, 0); alive = true; } catch {}
      if (alive) {
        try { process.kill(-pid, 'SIGKILL'); } catch {}
      }
    }
  } catch {}
  return true;
}
