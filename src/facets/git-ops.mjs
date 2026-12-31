// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// Stage 5 受控本地 Git 操作引擎：分支检查/切换、防脏暂存区污染 1:1 校验提交、敏感 Diff 拦截、pre-commit 保护与人工确认禁强推 push。

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runDeterministicCausalWrite } from '../runtime-store/causal-bookkeeping.mjs';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { buildAugmentedToolEnv } from '../guided-workbench/tool-locator.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { readPendingConfirmStore, readUiState } from '../runtime-store.mjs';
import {
  computeShannonEntropy,
  inspectPublicChatSensitivity,
  isValidChineseIdCard,
  maskSensitiveLiterals,
  redactText,
} from '../sheet-guard/redaction.mjs';
import {
  parseNameStatusZ,
  readGitCommitBlobBuffer,
  runReadonlyGitBuffer,
  sha256RawBytes,
} from '../guard/causal-commit-audit.mjs';

const execFileAsync = promisify(execFile);
const BRANCH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;
const REMOTE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const MAX_STAGED_DIFF_SCAN_BYTES = 4 * 1024 * 1024;
const MAX_COMMIT_SENSITIVE_HITS = 20;
const SENSITIVE_PATH_PATTERNS = [
  /(?:^|\/)\.env(?:\..+)?$/i,
  /(?:^|\/)\.skill-family-studio(?:\/|$)/,
  /(?:^|\/)eval-vault(?:\/|$)/,
  /(?:^|\/)(?:id_rsa|id_ed25519|.*\.pem|.*\.key|.*\.p12)$/i,
];

function makeGitErr(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function normalizeGitRelPath(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.startsWith(':(') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

function buildGitEnv(repoReal, { includeReleaseCreds = false } = {}) {
  return buildAugmentedToolEnv(process.env, {
    includeReleaseCreds,
    includeProxy: includeReleaseCreds,
    extraEnv: {
      GIT_CEILING_DIRECTORIES: dirname(repoReal),
      GIT_LITERAL_PATHSPECS: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    },
  });
}

async function execGit(repoReal, args, { timeoutMs = 15000, includeReleaseCreds = false, readonly = false, maxBuffer = 1024 * 1024 } = {}) {
  const prefix = readonly
    ? ['--no-optional-locks', '-c', 'core.quotePath=false']
    : ['-c', 'core.quotePath=false'];
  try {
    const res = await execFileAsync('git', [...prefix, ...args], {
      cwd: repoReal,
      timeout: timeoutMs,
      maxBuffer,
      env: buildGitEnv(repoReal, { includeReleaseCreds }),
    });
    return { exitCode: 0, stdout: String(res.stdout || ''), stderr: String(res.stderr || ''), maxBufferExceeded: false };
  } catch (err) {
    return {
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      stdout: String(err?.stdout || ''),
      stderr: String(err?.stderr || err?.message || 'git 执行失败'),
      maxBufferExceeded: err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
    };
  }
}

async function assertExactGitRepoRoot(repoReal) {
  const absRepo = await realpath(resolve(String(repoReal || '.'))).catch(() => resolve(String(repoReal || '.')));
  const topRes = await execGit(absRepo, ['rev-parse', '--show-toplevel'], { readonly: true, timeoutMs: 3000 });
  if (topRes.exitCode !== 0 || !topRes.stdout.trim()) {
    throw makeGitErr(400, 'NOT_A_GIT_REPO', '当前目录不是有效的 Git 仓库。');
  }
  const topReal = await realpath(resolve(topRes.stdout.trim())).catch(() => resolve(topRes.stdout.trim()));
  if (topReal !== absRepo) {
    throw makeGitErr(400, 'NOT_A_GIT_REPO', '当前目录未独立初始化 Git 仓库（已阻断向上访问父目录 Git 仓）。');
  }
  return absRepo;
}

async function computeCurrentStatusDigest(absRepo) {
  const branchRes = await execGit(absRepo, ['symbolic-ref', '--short', 'HEAD'], { readonly: true, timeoutMs: 3000 });
  const branch = branchRes.exitCode === 0 && branchRes.stdout.trim() ? branchRes.stdout.trim() : 'HEAD';
  const headRes = await execGit(absRepo, ['rev-parse', '--short=8', 'HEAD'], { readonly: true, timeoutMs: 3000 });
  const headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : '';
  const statusRes = await execGit(absRepo, ['status', '--porcelain', '-z', '-uall'], {
    readonly: true,
    timeoutMs: 4000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const statusDigest = createHash('sha256')
    .update(`${branch}|${headSha}|${statusRes.stdout}`)
    .digest('hex');
  return { branch, headSha, statusOut: statusRes.stdout, statusDigest };
}

function parseStagedDiffHunks(diffText) {
  const hunks = [];
  const lines = String(diffText || '').split('\n');
  let currentFile = '';
  let isBinaryFile = false;
  let currentHunk = null;
  let currentLineNum = 0;

  const flushHunk = () => {
    if (currentHunk && currentHunk.addedLines.length > 0) hunks.push(currentHunk);
    currentHunk = null;
  };

  for (const rawLine of lines) {
    if (rawLine.startsWith('diff --git ')) {
      flushHunk();
      isBinaryFile = false;
      const mDiff = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      currentFile = mDiff ? mDiff[2] : '';
      continue;
    }
    if (rawLine.startsWith('Binary files ') || rawLine === 'GIT binary patch') {
      flushHunk();
      isBinaryFile = true;
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      if (rawLine === '+++ /dev/null') currentFile = '';
      else if (rawLine.startsWith('+++ b/')) currentFile = rawLine.slice(6);
      else currentFile = rawLine.slice(4);
      continue;
    }
    if (isBinaryFile) continue;
    const mHunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
    if (mHunk) {
      flushHunk();
      currentLineNum = Number.parseInt(mHunk[1], 10) || 1;
      currentHunk = { file: currentFile, startLine: currentLineNum, addedLines: [] };
      continue;
    }
    if (!currentHunk) continue;
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      currentHunk.addedLines.push({ line: currentLineNum, text: rawLine.slice(1) });
      currentLineNum += 1;
    } else if (rawLine.startsWith(' ')) {
      currentLineNum += 1;
    }
  }
  flushHunk();
  return hunks;
}

function sanitizeCommitHitText(rawText, extraSecrets, maxLen = 80) {
  const flat = String(rawText ?? '').replace(/[\r\n]+/g, ' ').trim();
  const secondPass = redactText(flat, {
    mode: 'chat',
    includePii: true,
    includeT2: true,
    includeHostPaths: true,
    extraSecrets,
    contextualIdCardFallback: true,
    _skipHits: true,
  }).maskedText;
  return secondPass.length > maxLen ? `${secondPass.slice(0, maxLen - 1)}…` : secondPass;
}

const STRICT_TEST_SPEC_REL_PATH_RE = /^(?:artifacts\/(?:tests\/)?e2e\/E2E-[A-Za-z0-9._-]+\.md|(?:packages\/[^/]+\/)?test(?:s)?\/.+\.test\.[cm]?[jt]s)$/;
const SYNTHETIC_SK_TEST_PLACEHOLDER_RE = /^sk[-_]test[-_][a-z]+(?:[-_][a-z]+){1,4}(?:[-_]\d{1,4})?$/;
const EXPLICIT_TEST_FIXTURE_LINE_RE = /(?:夹具|金丝雀|canary|fixture|虚拟替身|仿真替身)/i;

function hasHighOrderSyntheticDigits(digits) {
  const s = String(digits ?? '');
  if (!/^\d{16,19}$/.test(s)) return false;
  if (/(?:(\d)\1){4,}/.test(s) || /(\d)\1{5,}/.test(s)) return true;
  let asc = 1;
  let desc = 1;
  for (let i = 1; i < s.length; i += 1) {
    const diff = s.charCodeAt(i) - s.charCodeAt(i - 1);
    asc = diff === 1 ? asc + 1 : 1;
    desc = diff === -1 ? desc + 1 : 1;
    if (asc >= 8 || desc >= 8) return true;
  }
  return false;
}

const NATIONAL_STD_SAMPLE_ID = ['110105', '19491231', '002X'].join('');

function isSyntheticTestFixtureCommitFinding(finding, hunkText, lineText, isTestSpecFile) {
  if (!isTestSpecFile || !finding || typeof finding !== 'object') return false;
  const matched = hunkText.slice(finding.start ?? 0, finding.end ?? 0);
  if (!matched) return false;
  const rule = String(finding.rule || finding.reason || '');
  if (rule === 'secret_token') {
    return matched.length <= 32
      && !/[A-Z]/.test(matched)
      && SYNTHETIC_SK_TEST_PLACEHOLDER_RE.test(matched)
      && computeShannonEntropy(matched) < 3.6;
  }
  if (!EXPLICIT_TEST_FIXTURE_LINE_RE.test(String(lineText ?? ''))) return false;
  if (rule === 'pii_bank_card') return hasHighOrderSyntheticDigits(matched);
  if (rule === 'pii_id_card') {
    return !isValidChineseIdCard(matched) || matched.toUpperCase() === NATIONAL_STD_SAMPLE_ID;
  }
  return false;
}

export function scanStagedDiffHunksForSecrets(diffStdout, extraSecrets = []) {
  const hunks = parseStagedDiffHunks(diffStdout);
  const allHits = [];
  const reasonSet = new Set();

  for (const hunk of hunks) {
    const lineStarts = [];
    const parts = [];
    let offset = 0;
    for (const entry of hunk.addedLines) {
      lineStarts.push(offset);
      parts.push(entry.text);
      offset += entry.text.length + 1;
    }
    const hunkText = parts.join('\n');
    const cleanRelFile = String(hunk.file || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const isTestSpecFile = STRICT_TEST_SPEC_REL_PATH_RE.test(cleanRelFile);
    const safeFile = sanitizeCommitHitText(hunk.file || '(unknown)', extraSecrets, 160);

    const resolveAddedEntry = (charOffset) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= charOffset) lo = mid + 1;
        else hi = mid - 1;
      }
      return hunk.addedLines[Math.max(0, hi)] || { line: hunk.startLine, text: '' };
    };

    const redRes = redactText(hunkText, {
      mode: 'chat',
      includePii: true,
      includeT2: true,
      includeHostPaths: false,
      extraSecrets,
      contextualIdCardFallback: true,
    });
    if (redRes.redacted) {
      for (let i = 0; i < redRes.findings.length; i += 1) {
        const f = redRes.findings[i];
        const addedEntry = resolveAddedEntry(f.start ?? 0);
        if (isSyntheticTestFixtureCommitFinding(f, hunkText, addedEntry.text, isTestSpecFile)) continue;
        const hit = redRes.hits?.[i];
        const rule = String(f.rule || f.reason || 'sensitive');
        reasonSet.add(rule);
        allHits.push({
          file: safeFile,
          line: addedEntry.line ?? hunk.startLine,
          tier: String(f.tier || 'T2'),
          rule,
          maskedSnippet: sanitizeCommitHitText(hit?.maskedSnippet || f.replacement || '[已脱敏凭据]', extraSecrets, 80),
        });
      }
    }

    const extraSens = inspectPublicChatSensitivity(hunkText, { endpointTier: 'public_cloud', extraSecrets });
    if (extraSens.intercepted) {
      for (const extraReason of extraSens.reasons) {
        if (extraReason !== 'public_sensitive_table' && extraReason !== 'proprietary_price_window') continue;
        reasonSet.add(extraReason);
        allHits.push({
          file: safeFile,
          line: hunk.startLine,
          tier: 'T2',
          rule: extraReason,
          maskedSnippet: extraReason === 'public_sensitive_table' ? '[已脱敏字段]' : '[已脱敏数值]',
        });
      }
    }
  }

  return {
    intercepted: allHits.length > 0,
    reasons: [...reasonSet],
    hits: allHits.slice(0, MAX_COMMIT_SENSITIVE_HITS),
    totalHits: allHits.length,
  };
}

export async function readGitDiffPreview({ repoReal, relPath } = {}) {
  const absRepo = await assertExactGitRepoRoot(repoReal);
  const norm = normalizeGitRelPath(relPath);
  if (!norm) throw makeGitErr(400, 'INVALID_PATH', '无效的文件相对路径。');
  const diffRes = await execGit(absRepo, ['diff', '--', norm], { readonly: true, timeoutMs: 5000 });
  let text = diffRes.stdout;
  if (!text.trim()) {
    const cachedRes = await execGit(absRepo, ['diff', '--cached', '--', norm], { readonly: true, timeoutMs: 5000 });
    text = cachedRes.stdout;
  }
  const clipped = text.length > 24 * 1024 ? `${text.slice(0, 24 * 1024)}\n... (已截断)` : text;
  return {
    ok: true,
    relPath: norm,
    diffText: sanitizePublicText(clipped),
    truncated: text.length > 24 * 1024,
  };
}

export async function inspectGitBranches({ repoReal } = {}) {
  const absRepo = await assertExactGitRepoRoot(repoReal);
  const sym = await execGit(absRepo, ['symbolic-ref', '--short', 'HEAD'], { readonly: true, timeoutMs: 3000 });
  const detachedHead = sym.exitCode !== 0 || !sym.stdout.trim();
  const currentBranch = detachedHead ? 'HEAD' : sym.stdout.trim();
  const listRes = await execGit(absRepo, ['branch', '--format=%(refname:short)'], { readonly: true, timeoutMs: 3000 });
  const branches = listRes.stdout.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 50);
  const remRes = await execGit(absRepo, ['remote'], { readonly: true, timeoutMs: 3000 });
  const remotes = remRes.stdout.split('\n').map(s => s.trim()).filter(Boolean).slice(0, 10);

  let ahead = 0;
  let behind = 0;
  let upstream = null;
  if (!detachedHead) {
    const upRes = await execGit(absRepo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { readonly: true, timeoutMs: 3000 });
    if (upRes.exitCode === 0 && upRes.stdout.trim()) {
      upstream = upRes.stdout.trim();
      const cntRes = await execGit(absRepo, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], { readonly: true, timeoutMs: 3000 });
      const parts = cntRes.stdout.trim().split(/\s+/);
      if (parts.length >= 2) {
        ahead = Number(parts[0]) || 0;
        behind = Number(parts[1]) || 0;
      }
    }
  }
  return { ok: true, currentBranch, detachedHead, branches, remotes, upstream, ahead, behind };
}

export async function checkoutGitBranch({ repoReal, branchName, createNew = false } = {}) {
  const absRepo = await assertExactGitRepoRoot(repoReal);
  const cleanBranch = String(branchName || '').trim();
  if (!BRANCH_NAME_RE.test(cleanBranch) || cleanBranch.includes('..') || cleanBranch.startsWith('-')) {
    throw makeGitErr(400, 'INVALID_BRANCH_NAME', `非法的分支名称："${cleanBranch}"。`);
  }
  return await defaultWriteLeaseManager.withWriteLease(
    absRepo,
    async () => {
      const st = await execGit(absRepo, ['status', '--porcelain'], { readonly: true, timeoutMs: 3000 });
      if (st.stdout.trim()) {
        throw makeGitErr(409, 'DIRTY_WORKTREE_CHECKOUT_BLOCKED', '当前工作区存在未提交改动，为防改动丢失已阻止切换分支，请先提交或清理改动。');
      }
      const args = createNew ? ['checkout', '-b', cleanBranch] : ['checkout', cleanBranch];
      const out = await execGit(absRepo, args, { timeoutMs: 8000 });
      if (out.exitCode !== 0) {
        throw makeGitErr(409, 'GIT_CHECKOUT_FAILED', sanitizePublicText(out.stderr || out.stdout || '切换分支失败。'));
      }
      return { ok: true, currentBranch: cleanBranch, created: Boolean(createNew) };
    },
    { owner: 'git:checkout' },
  );
}

export async function executeControlledGitCommit({
  repoReal,
  storageRoot = null,
  paths = [],
  commitMessage = '',
  expectedStatusDigest = null,
  hitlConfirmed = false,
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
  repoId = null,
  assertReviewGateClear = null,
  reviewGateContext = null,
} = {}) {
  if (hitlConfirmed !== true) {
    throw makeGitErr(400, 'HITL_CONFIRMATION_REQUIRED', '执行本地 Git 提交需要人工显式确认（hitlConfirmed: true）。');
  }
  const cleanMsg = String(commitMessage || '').trim();
  if (!cleanMsg || cleanMsg.length > 2000) {
    throw makeGitErr(400, 'INVALID_COMMIT_MESSAGE', '提交说明不能为空且不超过 2000 字。');
  }
  const cleanPaths = [...new Set((Array.isArray(paths) ? paths : []).map(normalizeGitRelPath).filter(Boolean))];
  if (cleanPaths.length === 0) {
    throw makeGitErr(400, 'EMPTY_COMMIT_PATHS', '请至少勾选 1 个拟提交文件路径。');
  }
  for (const p of cleanPaths) {
    if (SENSITIVE_PATH_PATTERNS.some(re => re.test(p))) {
      throw makeGitErr(409, 'SENSITIVE_FILE_BLOCKED', `检测到敏感路径 "${p}"，安全守卫已阻止纳入本地提交。`);
    }
  }

  const absRepo = await assertExactGitRepoRoot(repoReal);
  return await defaultWriteLeaseManager.withWriteLease(
    { rootReal: absRepo, owner: 'git:commit' },
    async () => {
      // 0. 统一前置审阅门禁（位于任何暂存区 reset / git add 操作前，门禁失败绝不污染暂存区）
      if (typeof assertReviewGateClear === 'function') {
        await assertReviewGateClear(
          reviewGateContext && typeof reviewGateContext === 'object'
            ? reviewGateContext
            : {
                repoReal: absRepo,
                storageRoot: storageRoot || absRepo,
                actionLabel: '执行受控本地 Git 提交',
              },
        );
      }

      // 1. 拦截处于 L4 pending_confirm 待确认态的改动
      const pendingRes = await readPendingConfirmStore({
        workspaceRoot: storageRoot || absRepo,
        homeDir,
        runtimeBaseDir,
      }).catch(() => ({ pendingItems: [] }));
      const pendingPathSet = new Set();
      for (const it of (pendingRes?.pendingItems || [])) {
        for (const cp of (Array.isArray(it?.changedPaths) ? it.changedPaths : [])) {
          const norm = normalizeGitRelPath(cp);
          if (norm) pendingPathSet.add(norm);
        }
      }
      const blockedPending = cleanPaths.filter(p => pendingPathSet.has(p));
      if (blockedPending.length > 0) {
        throw makeGitErr(
          409,
          'PENDING_CONFIRM_UNRESOLVED',
          `以下文件仍处于 AI 修订待确认态（pending_confirm），请先在对话中点「确认采纳」后再提交：${blockedPending.join('、')}`,
        );
      }

      // 2. 校验工作树状态摘要防 TOCTOU
      const curState = await computeCurrentStatusDigest(absRepo);
      if (expectedStatusDigest && expectedStatusDigest !== curState.statusDigest) {
        throw makeGitErr(409, 'GIT_STATUS_DRIFTED', '工作树状态自预览后已发生变化，请刷新交付状态并重新核对后再提交。');
      }

      // 3. 隔离暂存：先清空旧脏暂存区，再精确 add 勾选白名单并 1:1 校验
      const headExists = Boolean(curState.headSha);
      if (headExists) {
        await execGit(absRepo, ['reset', '--quiet', 'HEAD']);
      } else {
        await execGit(absRepo, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '.']);
      }

      const addRes = await execGit(absRepo, ['add', '--', ...cleanPaths], { timeoutMs: 10000 });
      if (addRes.exitCode !== 0) {
        throw makeGitErr(409, 'GIT_ADD_FAILED', sanitizePublicText(addRes.stderr || '暂存勾选文件失败。'));
      }

      const cachedNamesRes = await execGit(absRepo, ['diff', '--cached', '--name-only'], { readonly: true, timeoutMs: 5000 });
      const stagedList = cachedNamesRes.stdout.split('\n').map(normalizeGitRelPath).filter(Boolean);
      const wantedSet = new Set(cleanPaths);
      const unexpectedStaged = stagedList.filter(p => !wantedSet.has(p));
      if (unexpectedStaged.length > 0 || stagedList.length === 0) {
        if (headExists) await execGit(absRepo, ['reset', '--quiet', 'HEAD']);
        throw makeGitErr(
          409,
          'STAGED_SET_MISMATCH',
          stagedList.length === 0
            ? '所选文件无实际变更可提交。'
            : `暂存区检出未勾选文件（${unexpectedStaged.join('、')}），已自动回滚暂存区。`,
        );
      }

      const rollbackStaged = async () => {
        if (headExists) await execGit(absRepo, ['reset', '--quiet', 'HEAD']);
        else await execGit(absRepo, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '.']);
      };

      // 4. 按文件与 hunk 全量扫描新增 Diff 内容（废除 64KB 静默截断，超 4 MiB 安全上限 fail-closed 拦阻）
      const uiCur = await readUiState({ workspaceRoot: storageRoot || absRepo, homeDir, runtimeBaseDir }).catch(() => null);
      const secTier = uiCur?.state?.securityTier || 'public';
      if (secTier !== 'intranet' && secTier !== 'intranet_private') {
        const diffCheck = await execGit(absRepo, ['diff', '--cached', '--unified=0'], {
          readonly: true,
          timeoutMs: 15000,
          maxBuffer: MAX_STAGED_DIFF_SCAN_BYTES + 65536,
        });
        if (diffCheck.maxBufferExceeded || Buffer.byteLength(diffCheck.stdout, 'utf8') > MAX_STAGED_DIFF_SCAN_BYTES) {
          await rollbackStaged();
          throw makeGitErr(
            409,
            'COMMIT_DIFF_TOO_LARGE',
            '本次暂存改动差分超过安全扫描上限（4 MiB），为防止敏感内容漏检已阻止提交并回滚暂存区。请按模块拆分为多批小粒度提交（单批不超过 4 MiB）后重试。',
            { blocked: true, maxScanBytes: MAX_STAGED_DIFF_SCAN_BYTES },
          );
        }
        const scanRes = scanStagedDiffHunksForSecrets(diffCheck.stdout, extraSecrets);
        if (scanRes.intercepted) {
          await rollbackStaged();
          throw makeGitErr(
            409,
            'COMMIT_SENSITIVE_CONTENT_BLOCKED',
            `检测到暂存改动正文包含 ${scanRes.totalHits} 处未脱敏敏感内容，已阻止提交并回滚暂存区。`,
            {
              blocked: true,
              reasons: scanRes.reasons,
              hits: scanRes.hits,
              totalHits: scanRes.totalHits,
            },
          );
        }
      }

      // 5. 执行本地提交（严禁 --no-verify，完整尊重仓库 pre-commit 钩子，并强制对 hookOutput 脱敏）
      const parentHeadRes = await execGit(absRepo, ['rev-parse', 'HEAD'], { readonly: true, timeoutMs: 3000 });
      const parentHead = parentHeadRes.exitCode === 0 && /^[0-9a-f]{40,64}$/i.test(parentHeadRes.stdout.trim())
        ? parentHeadRes.stdout.trim()
        : null;
      const commitRes = await execGit(absRepo, ['commit', '-m', cleanMsg], { timeoutMs: 60000 });
      if (commitRes.exitCode !== 0) {
        await rollbackStaged();
        const rawHookOut = `${commitRes.stdout}\n${commitRes.stderr}`.trim().slice(0, 4000);
        const safeHookOut = sanitizePublicText(maskSensitiveLiterals(rawHookOut, { extraSecrets }));
        const rawErrMsg = `${commitRes.stderr}\n${commitRes.stdout}`.trim() || '本地提交失败（可能被 pre-commit 钩子拦截）。';
        const safeErrMsg = sanitizePublicText(maskSensitiveLiterals(rawErrMsg, { extraSecrets }));
        throw makeGitErr(
          409,
          'GIT_COMMIT_HOOK_OR_FAILED',
          safeErrMsg,
          { hookOutput: safeHookOut },
        );
      }

      const newHead = await execGit(absRepo, ['rev-parse', '--short=8', 'HEAD'], { readonly: true, timeoutMs: 3000 });
      const newHeadFullRes = await execGit(absRepo, ['rev-parse', 'HEAD'], { readonly: true, timeoutMs: 3000 });
      const newHeadFull = /^[0-9a-f]{40,64}$/i.test(newHeadFullRes.stdout.trim()) ? newHeadFullRes.stdout.trim() : null;

      // 6. 受控提交完成后补写确定性因果 run-record 与审计链事件（失败如实回报，不伪称完成）
      let causalRecorded = false;
      let causalRunId = null;
      let causalRecordError = null;
      let commitEntries = [];
      let changedPaths = [];
      if (!newHeadFull) {
        causalRecordError = '受控提交后无法读取新 HEAD，未写入因果记录';
      } else if (!parentHead) {
        causalRecordError = '受控提交缺少父提交基线（parentHead 不可读），未写入因果记录';
      } else {
        const diffRes = await runReadonlyGitBuffer(
          absRepo,
          ['diff', '--name-status', '-z', '--no-renames', `${parentHead}..${newHeadFull}`],
          { timeoutMs: 10000 },
        );
        if (!diffRes.ok) {
          const detail = diffRes.stderr ? `：${diffRes.stderr}` : '';
          causalRecordError = sanitizePublicText(`受控提交变更差分读取失败，未写入因果记录${detail}`);
        } else {
          const changed = parseNameStatusZ(diffRes.stdout.toString('utf8'));
          changedPaths = changed.map(c => c.path).sort((a, b) => a.localeCompare(b));
          for (const ch of changed) {
            if (ch.changeKind === 'deleted') {
              commitEntries.push({ path: ch.path, status: ch.status, changeKind: 'deleted', deleted: true, sha256: null });
              continue;
            }
            const blob = await readGitCommitBlobBuffer(absRepo, newHeadFull, ch.path);
            const entry = blob.exists
              ? { path: ch.path, status: ch.status, changeKind: ch.changeKind, deleted: false, sha256: sha256RawBytes(blob.bytes) }
              : { path: ch.path, status: ch.status, changeKind: 'deleted', deleted: true, sha256: null };
            commitEntries.push(entry);
          }
          commitEntries.sort((a, b) => a.path.localeCompare(b.path));
          try {
            const ancestryRes = await runReadonlyGitBuffer(absRepo, ['rev-list', '-n', '64', parentHead], { timeoutMs: 5000 });
            const ancestors = [
              parentHead,
              ...(ancestryRes.ok ? ancestryRes.stdout.toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean) : []),
            ];
            const uniqueAncestors = [...new Set(ancestors)];
            await runDeterministicCausalWrite(
              {
                repoReal: absRepo,
                repoId: repoId || (reviewGateContext?.record?.id ?? null),
                homeDir,
                runtimeBaseDir,
                action: 'controlled_git_commit',
                owner: 'git:commit',
                auditEvent: {
                  action: 'controlled_git_commit',
                  gitAction: 'git_commit',
                  baseHead: parentHead,
                  recordedHead: newHeadFull,
                  commitPaths: changedPaths,
                  targets: changedPaths,
                },
                recordExtras: ({ runId, completedAt }) => ({
                  recordedHead: newHeadFull,
                  baseHead: parentHead,
                  parentHead,
                  ancestors: uniqueAncestors,
                  changedPaths,
                  commitEntries: commitEntries,
                  controlledSource: 'studio-local-server',
                  idempotencyKey: `controlled-git-commit:${newHeadFull}`,
                  controlledCommit: {
                    source: 'studio-local-server',
                    kind: 'controlled_git_commit',
                    recordedAt: completedAt,
                    baseHead: parentHead,
                    parentHead,
                    recordedHead: newHeadFull,
                    ancestors: uniqueAncestors,
                    changedPaths,
                    entries: commitEntries,
                    commitMessageSha256: createHash('sha256').update(cleanMsg, 'utf8').digest('hex'),
                  },
                  controlledGitCommit: {
                    source: 'studio-local-server',
                    kind: 'controlled_git_commit',
                    recordedAt: completedAt,
                    baseHead: parentHead,
                    parentHead,
                    recordedHead: newHeadFull,
                    ancestors: uniqueAncestors,
                    changedPaths,
                    paths: changedPaths,
                    entries: commitEntries,
                  },
                }),
                onRecordWritten: (rec) => { causalRunId = rec?.runId || null; },
              },
              async () => ({ committedFiles: stagedList, recordedHead: newHeadFull }),
            );
            causalRecorded = true;
          } catch (err) {
            causalRecordError = sanitizePublicText(err?.message || '受控提交因果记录写入失败');
          }
        }
      }
      return {
        ok: true,
        commitSha: newHead.stdout.trim() || null,
        committedFiles: stagedList,
        output: sanitizePublicText(commitRes.stdout.trim().slice(0, 1000)),
        baseHead: parentHead,
        recordedHead: newHeadFull,
        causalRecorded,
        ...(causalRunId ? { causalRunId } : {}),
        ...(causalRecordError ? { causalRecordError } : {}),
      };
    },
  );
}

export async function executeControlledGitPush({
  repoReal,
  remote = 'origin',
  branch = '',
  hitlConfirmed = false,
} = {}) {
  if (hitlConfirmed !== true) {
    throw makeGitErr(400, 'HITL_CONFIRMATION_REQUIRED', '推送代码到远端需要人工显式确认（hitlConfirmed: true）。');
  }
  const cleanRemote = String(remote || 'origin').trim();
  if (!REMOTE_NAME_RE.test(cleanRemote)) {
    throw makeGitErr(400, 'INVALID_REMOTE_NAME', `非法的远端名称："${cleanRemote}"。`);
  }
  const absRepo = await assertExactGitRepoRoot(repoReal);
  const sym = await execGit(absRepo, ['symbolic-ref', '--short', 'HEAD'], { readonly: true, timeoutMs: 3000 });
  const activeBranch = sym.exitCode === 0 ? sym.stdout.trim() : '';
  if (!activeBranch) {
    throw makeGitErr(409, 'DETACHED_HEAD_PUSH_BLOCKED', '当前处于游离 HEAD 状态，无法直接推送，请先切换至明确分支。');
  }
  const targetBranch = String(branch || activeBranch).trim();
  if (targetBranch !== activeBranch) {
    throw makeGitErr(409, 'BRANCH_MISMATCH', `请求推送分支 "${targetBranch}" 与当前检出分支 "${activeBranch}" 不一致。`);
  }

  return await defaultWriteLeaseManager.withWriteLease(
    absRepo,
    async () => {
      // 严禁 --force / --force-with-lease 盲推
      const pushRes = await execGit(absRepo, ['push', cleanRemote, targetBranch], {
        timeoutMs: 60000,
        includeReleaseCreds: true,
      });
      if (pushRes.exitCode !== 0) {
        throw makeGitErr(
          409,
          'GIT_PUSH_FAILED',
          sanitizePublicText(`${pushRes.stderr}\n${pushRes.stdout}`.trim() || '远端推送失败，请检查网络、代理或远端分支偏离状态。'),
        );
      }
      return {
        ok: true,
        remote: cleanRemote,
        branch: targetBranch,
        output: sanitizePublicText(`${pushRes.stdout}\n${pushRes.stderr}`.trim().slice(0, 1500)),
      };
    },
    { owner: 'git:push' },
  );
}
