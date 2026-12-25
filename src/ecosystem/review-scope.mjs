// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 审阅范围真值分层：基于 Git 工作区脏集 ∪ 未合入提交集、文档级版本锁健康度、frontmatter 定稿态与 .review.json 收据区分「本轮待审 (active)」「存量历史基线 (baseline)」与「测试/契约参考 (reference)」。

import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DRAFT_STATUS_RE = /^(draft|proposed|reviewing|in_review|todo|pending|wip)$/i;
const EXEMPT_DISPOSITION_RE = /^(deferred|dropped|abandoned|merged)$/i;
const TEST_SPEC_TYPE_RE = /(?:^|[_-])(e2e|test_spec|test_plan|test_case)(?:$|[_-])/i;
const E2E_PATH_RE = /^artifacts\/tests\/e2e\//i;

function normalizeRelPath(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function sha256Text(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

async function execGitQuiet(repoReal, args, timeoutMs = 1500) {
  try {
    const { stdout } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repoReal,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    });
    return String(stdout || '');
  } catch {
    return null;
  }
}

export async function inspectGitDirtyPathsForReview(repoReal) {
  if (!repoReal || !existsSync(join(repoReal, '.git'))) {
    return { hasGit: false, dirtyPaths: new Set(), committedSinceBasePaths: new Set() };
  }
  const porcelain = await execGitQuiet(repoReal, ['status', '--porcelain', '-uall'], 2000);
  if (porcelain === null) {
    return { hasGit: false, dirtyPaths: new Set(), committedSinceBasePaths: new Set() };
  }
  const dirtyPaths = new Set();
  for (const rawLine of porcelain.split('\n')) {
    if (!rawLine || rawLine.length < 4) continue;
    let pathPart = rawLine.slice(3).trim();
    if (pathPart.includes(' -> ')) {
      pathPart = pathPart.split(' -> ').pop().trim();
    }
    pathPart = pathPart.replace(/^"|"$/g, '');
    const norm = normalizeRelPath(pathPart);
    if (norm) dirtyPaths.add(norm);
  }

  // 双锚点防本地 git commit 洗白：检查当前分支相对上游跟踪分支或远端默认分支的未合入本地提交增量
  const committedSinceBasePaths = new Set();
  const baseCandidates = ['@{u}', 'origin/HEAD'];
  for (const ref of baseCandidates) {
    const mergeBase = await execGitQuiet(repoReal, ['merge-base', 'HEAD', ref], 1200);
    const cleanBase = String(mergeBase || '').trim();
    if (!cleanBase) continue;
    const diffOut = await execGitQuiet(repoReal, ['diff', '--name-only', `${cleanBase}...HEAD`], 1500);
    if (diffOut !== null) {
      for (const ln of diffOut.split('\n')) {
        const norm = normalizeRelPath(ln);
        if (norm) committedSinceBasePaths.add(norm);
      }
      break;
    }
  }

  return { hasGit: true, dirtyPaths, committedSinceBasePaths };
}

export function isTestSpecReviewItem(item) {
  if (!item || typeof item !== 'object') return false;
  const t = String(item.type || '').trim();
  const p = normalizeRelPath(item.path || '');
  if (TEST_SPEC_TYPE_RE.test(t) || E2E_PATH_RE.test(p)) return true;
  if (item.category === 'verification' && /^artifacts\/tests\//i.test(p)) return true;
  return false;
}

/**
 * 为 reviewItems 标注客观真值范围（含文档级版本锁精准判定，修改 src/ 源码绝不误伤历史定稿基线）：
 * - reference：机器数据契约（JSON/YAML）或 Stage 4 测试规格（E2E/test_spec），不占 Stage 1/2 方案待审分母；
 * - baseline：已在 Git 入库且非本轮增量（不在脏集与未合入提交集）、frontmatter 定稿、文档自身无锁漂移/收据漂移/孤立报错的历史存量制品；
 * - active：本轮 Git 新增/修改/未合入本地提交、非 Git 新仓、草稿态、存在文档自身漂移或孤立告警，必须经人工审阅签收。
 */
export async function annotateReviewItemsScope({
  repoReal,
  reviewItems = [],
  contents = null,
  versionLock = null,
  validationIssues = [],
} = {}) {
  const { hasGit, dirtyPaths, committedSinceBasePaths } = await inspectGitDirtyPathsForReview(repoReal);

  const issueNodeUids = new Set();
  const issuePaths = new Set();
  for (const iss of Array.isArray(validationIssues) ? validationIssues : []) {
    if (!iss) continue;
    // 仅图谱结构级 error 告警才把历史已入库文档打回 active；诸如 ORPHAN_SCENARIO 等非阻断 warning（feature 停用画像常态）不污染历史基线
    const sev = String(iss.severity || 'error').toLowerCase();
    if (sev !== 'error') continue;
    if (iss.node) issueNodeUids.add(String(iss.node));
    if (iss.path) issuePaths.add(normalizeRelPath(iss.path));
  }

  // 文档级版本锁精准匹配：仅当锁问题直接涉及该文档自身路径或节点时才牵连该文档；纯下游 src/ 代码锁陈旧绝不牵连未改动的历史 baseline 文档
  const lockStalePaths = new Set();
  const lockStaleNodes = new Set();
  const lockIssues = Array.isArray(versionLock?.issues) ? versionLock.issues : [];
  for (const li of lockIssues) {
    if (!li) continue;
    const isCodeOnlyStale = String(li.code || '').toLowerCase().includes('code_hash') && !String(li.path || '').startsWith('artifacts/');
    if (isCodeOnlyStale) continue;
    if (li.path) lockStalePaths.add(normalizeRelPath(li.path));
    if (li.sourcePath) lockStalePaths.add(normalizeRelPath(li.sourcePath));
    if (li.targetPath) lockStalePaths.add(normalizeRelPath(li.targetPath));
    if (li.node) lockStaleNodes.add(String(li.node));
  }
  const hasLockPresent = Boolean(versionLock?.present);

  let activeCount = 0;
  let baselineCount = 0;
  let referenceCount = 0;
  let changedTestSpecCount = 0;

  const mtimeByPath = new Map();
  if (repoReal) {
    const uniquePaths = [...new Set(
      (Array.isArray(reviewItems) ? reviewItems : [])
        .map(item => normalizeRelPath(item?.path || ''))
        .filter(Boolean),
    )];
    await Promise.all(uniquePaths.map(async relPath => {
      let mtimeMs = null;
      try {
        const st = await lstat(join(repoReal, relPath));
        if (!st.isSymbolicLink() && st.isFile() && Number.isFinite(st.mtimeMs)) mtimeMs = st.mtimeMs;
      } catch {}
      mtimeByPath.set(relPath, mtimeMs);
    }));
  }

  const annotated = (Array.isArray(reviewItems) ? reviewItems : []).map(item => {
    const normPath = normalizeRelPath(item?.path || '');
    const mtimeMs = (normPath && mtimeByPath.get(normPath) !== null && mtimeByPath.get(normPath) !== undefined)
      ? mtimeByPath.get(normPath)
      : (typeof item?.mtimeMs === 'number' && Number.isFinite(item.mtimeMs) ? item.mtimeMs : null);
    const rawContent = contents && typeof contents.get === 'function' && normPath
      ? (contents.get(normPath) ?? null)
      : null;
    const contentSha256 = typeof rawContent === 'string' ? sha256Text(rawContent) : (item?.contentSha256 || null);
    const isTestSpec = isTestSpecReviewItem(item);
    const isMachineContract = Boolean(item?.isMachineContract);
    const isDirty = Boolean(normPath && dirtyPaths.has(normPath));
    const isCommittedUnmerged = Boolean(normPath && committedSinceBasePaths.has(normPath));
    const isChangedInRound = Boolean(isDirty || isCommittedUnmerged);

    if (isMachineContract || isTestSpec) {
      referenceCount += 1;
      if (isTestSpec && isChangedInRound) changedTestSpecCount += 1;
      return {
        ...item,
        ...(contentSha256 ? { contentSha256 } : {}),
        hasGit,
        isDirty,
        isCommittedUnmerged,
        mtimeMs,
        isTestSpec,
        reviewScope: 'reference',
        baselineApproved: false,
        isChangedInRound: isTestSpec ? isChangedInRound : false,
      };
    }

    const isDraftStatus = DRAFT_STATUS_RE.test(String(item?.status || '').trim());
    const isDispositionExempt = EXEMPT_DISPOSITION_RE.test(String(item?.disposition || '').trim());
    const indStatus = String(item?.independentReview?.status || '').trim().toLowerCase();
    const indVerdict = String(item?.independentReview?.verdict || '').trim().toUpperCase();
    const hasMatchedPassReceipt = indStatus === 'matched' && indVerdict === 'PASS';
    const hasReceiptIssue = indStatus === 'drifted' || indStatus === 'failed';
    const hasDirectDocLockIssue = Boolean(
      (normPath && lockStalePaths.has(normPath))
      || (item?.uid && lockStaleNodes.has(String(item.uid))),
    );
    const hasNodeIssue = Boolean(
      item?.isIsolated
      || (item?.uid && issueNodeUids.has(String(item.uid)))
      || (normPath && issuePaths.has(normPath)),
    );

    const isHistoricalBaseline = Boolean(
      hasGit
      && !isDirty
      && !isCommittedUnmerged
      && !isDraftStatus
      && !hasReceiptIssue
      && !hasNodeIssue
      && !hasDirectDocLockIssue
      && (hasLockPresent || hasMatchedPassReceipt),
    );

    if (isHistoricalBaseline || isDispositionExempt) {
      baselineCount += 1;
      return {
        ...item,
        ...(contentSha256 ? { contentSha256 } : {}),
        hasGit,
        isDirty,
        isCommittedUnmerged,
        mtimeMs,
        isTestSpec: false,
        reviewScope: 'baseline',
        baselineApproved: true,
        baselineReason: isDispositionExempt
          ? `已声明本轮不交付处置 (${item?.disposition})`
          : (hasMatchedPassReceipt
              ? '已入库且经仓内独立审阅收据 (.review.json) 核验'
              : '已入库并完成追溯锁定的历史定稿基线'),
      };
    }

    activeCount += 1;
    const activeReasons = [];
    if (!hasGit) activeReasons.push('当前目录尚未建立 Git 基线');
    else if (isDirty) activeReasons.push('本轮工作区新增或已改动');
    else if (isCommittedUnmerged) activeReasons.push('本轮本地新提交尚未完成基线合入');
    if (isDraftStatus) activeReasons.push(`文档处于未定稿态 (${item?.status})`);
    if (hasReceiptIssue) activeReasons.push('独立审阅收据存在漂移或未通过');
    if (hasDirectDocLockIssue) activeReasons.push('本文档追溯版本锁未就绪或存在漂移');
    if (hasNodeIssue) activeReasons.push('存在图谱/孤立节点告警');
    if (hasGit && !isDirty && !isCommittedUnmerged && !hasLockPresent && !hasMatchedPassReceipt) {
      activeReasons.push('仓库尚未建立追溯版本锁');
    }

    return {
      ...item,
      ...(contentSha256 ? { contentSha256 } : {}),
      hasGit,
      isDirty,
      isCommittedUnmerged,
      mtimeMs,
      isTestSpec: false,
      reviewScope: 'active',
      baselineApproved: false,
      activeReviewReason: activeReasons[0] || '待人工审阅签收',
    };
  });

  return {
    reviewItems: annotated,
    reviewScopeSummary: {
      hasGit,
      activeCount,
      baselineCount,
      referenceCount,
      changedTestSpecCount,
      totalAllCount: annotated.length,
    },
  };
}
