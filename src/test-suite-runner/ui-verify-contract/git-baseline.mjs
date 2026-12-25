// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// Git HEAD 不可变参考基线、bootstrap 永久失效语义与契约门禁判定。

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  BASELINE_FINAL_SIGNOFF_STUB_KIND,
  BASELINE_REL_PATH,
  BOOTSTRAP_MARKER,
  CONTRACT_RELAXATION_STUB_KIND,
  DEFAULT_REPO_ROOT,
  DESIGN_DOC_REL_PATH,
  GateError,
  NOT_APPLICABLE,
  canonicalBaselineHash,
  canonicalJson,
  digestCanonical,
  isHex64,
  isNonEmptyString,
  isPlainObject,
  normalizeHex,
  sha256Hex,
  throwGate,
} from './shared.mjs';
import { parseDesignUiArchitectureContract } from './parse.mjs';
import {
  collectExpectedMismatches,
  readApprovalStub,
  validateApprovalStub,
  validateBaselineDocument,
} from './stubs-baseline.mjs';
import { classifyContractTightening, computeContractRelaxationDiff } from './triage.mjs';
import { computeGateCodeDigest, isInsideRoot, normalizeRepoRealSync } from './gate-digest.mjs';

// ---------------------------------------------------------------------------
// 6. Git HEAD 基线与 bootstrap 门禁
// ---------------------------------------------------------------------------

function contractSnapshotFrom(contract) {
  const c = contract && typeof contract === 'object' ? contract : {};
  return {
    entropyVariantRegistry: Array.isArray(c.entropyVariantRegistry) ? c.entropyVariantRegistry : [],
    uiCapacityContract: Array.isArray(c.uiCapacityContract) ? c.uiCapacityContract : [],
    exemptions: Array.isArray(c.exemptions) ? c.exemptions : [],
    activeProbeRules: Array.isArray(c.activeProbeRules) ? c.activeProbeRules : [],
  };
}

function runGit(repoReal, args, { raw = false } = {}) {
  const stdout = execFileSync('git', args, {
    cwd: repoReal,
    encoding: raw ? 'buffer' : 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    maxBuffer: 16 * 1024 * 1024,
  });
  return raw ? stdout : String(stdout);
}

export function readHeadBaselineStateSync(repoReal) {
  let shallow;
  try {
    shallow = String(runGit(repoReal, ['rev-parse', '--is-shallow-repository'])).trim().toLowerCase();
  } catch (error) {
    throwGate('git_repository_unavailable', `无法读取 Git 仓库状态：${error.message}`, {
      failures: ['git_repository_unavailable', 'git_repository_unavailable'],
    });
  }
  if (shallow === 'true') {
    throwGate('shallow_repository_forbidden', '检测到浅克隆仓库，一律拒绝执行基线门禁（fail-closed）。', {
      failures: ['shallow_repository_forbidden'],
    });
  }
  let logOut;
  try {
    logOut = String(runGit(repoReal, ['log', '-1', '--format=%H', 'HEAD', '--', BASELINE_REL_PATH])).trim();
  } catch (error) {
    throwGate('git_log_failed', `无法读取基线历史提交：${error.message}`, {
      failures: ['git_log_failed'],
    });
  }
  if (!logOut) {
    return {
      mode: 'bootstrap',
      bootstrap: true,
      headBaselineDigest: BOOTSTRAP_MARKER,
      headBaselineHash: null,
      headCommit: null,
      headBaseline: null,
    };
  }
  const headCommit = logOut.split(/\s+/)[0];
  let headBytes;
  try {
    headBytes = runGit(repoReal, ['show', `HEAD:${BASELINE_REL_PATH}`], { raw: true });
  } catch {
    throwGate('head_baseline_missing', 'HEAD 历史曾存在基线文件但当前 HEAD 已不存在该基线，禁止继续（fail-closed）。', {
      failures: ['head_baseline_missing'],
    });
  }
  let headDoc;
  try {
    headDoc = JSON.parse(Buffer.isBuffer(headBytes) ? headBytes.toString('utf8') : String(headBytes));
  } catch (error) {
    throwGate('head_baseline_invalid', `HEAD 基线 JSON 解析失败：${error.message}`, {
      failures: ['head_baseline_invalid'],
    });
  }
  const docValidation = validateBaselineDocument(headDoc);
  if (!docValidation.ok) {
    throwGate('head_baseline_invalid', `HEAD 基线 Schema 校验失败：${docValidation.failures.join(', ')}`, {
      failures: ['head_baseline_invalid', ...docValidation.failures],
    });
  }
  const headHash = canonicalBaselineHash(headDoc);
  const pointer = headDoc.baselineCommit || headDoc.sourceCommit || headDoc.historyCommit || headDoc.headCommit || headDoc.commit;
  if (isNonEmptyString(pointer)) {
    const trimmed = pointer.trim();
    if (!/^[a-f0-9]{7,64}$/i.test(trimmed)) {
      throwGate('historical_baseline_pointer_invalid', `基线历史提交指针非法：${trimmed}`, {
        failures: ['historical_baseline_pointer_invalid'],
      });
    }
    let pointerBytes;
    try {
      pointerBytes = runGit(repoReal, ['show', `${trimmed}:${BASELINE_REL_PATH}`], { raw: true });
    } catch {
      throwGate('historical_baseline_pointer_missing', `基线历史提交指针 ${trimmed} 无法解析出基线文件。`, {
        failures: ['historical_baseline_pointer_missing'],
      });
    }
    let pointerDoc;
    try {
      pointerDoc = JSON.parse(Buffer.isBuffer(pointerBytes) ? pointerBytes.toString('utf8') : String(pointerBytes));
    } catch {
      throwGate('historical_baseline_pointer_mismatch', '基线历史提交指针内容不是合法 JSON。', {
        failures: ['historical_baseline_pointer_mismatch'],
      });
    }
    if (canonicalBaselineHash(pointerDoc) !== headHash) {
      throwGate('historical_baseline_pointer_mismatch', '基线历史提交指针内容与 HEAD 基线不一致，禁止指向更宽松的旧提交。', {
        failures: ['historical_baseline_pointer_mismatch'],
      });
    }
  }
  return {
    mode: 'head-baseline',
    bootstrap: false,
    headBaselineDigest: headHash,
    headBaselineHash: headHash,
    headCommit,
    headBaseline: headDoc,
  };
}

export function readDesignSourceSync(repoReal, { designPath = null, currentContract = null, currentDesignSha256 = null } = {}) {
  const relOrAbs = designPath || DESIGN_DOC_REL_PATH;
  const absPath = path.isAbsolute(relOrAbs)
    ? path.resolve(relOrAbs)
    : path.resolve(repoReal, ...String(relOrAbs).replace(/\\/g, '/').split('/'));
  if (!isInsideRoot(repoReal, absPath)) {
    throwGate('design_source_outside_repo', `设计真源路径越出仓库边界：${relOrAbs}`, {
      failures: ['design_source_outside_repo'],
    });
  }
  let stat;
  try {
    stat = lstatSync(absPath);
  } catch {
    throwGate('design_source_missing', `未找到设计真源：${DESIGN_DOC_REL_PATH}`, {
      failures: ['design_source_missing'],
    });
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throwGate('design_source_unsafe', '设计真源必须为常规实体文件。', {
      failures: ['design_source_unsafe'],
    });
  }
  const bytes = readFileSync(absPath);
  const designSha256 = sha256Hex(bytes);
  if (currentDesignSha256 && normalizeHex(currentDesignSha256) !== designSha256) {
    throwGate('design_source_sha_mismatch', `当前设计原件 SHA-256 与调用方声明不一致：${designSha256}`, {
      failures: ['design_source_sha_mismatch'],
    });
  }
  let parsed;
  try {
    parsed = parseDesignUiArchitectureContract(bytes.toString('utf8'));
  } catch (error) {
    throwGate('design_contract_invalid', `设计三机读块解析失败：${error.message}`, {
      failures: ['design_contract_invalid'],
    });
  }
  if (currentContract) {
    const supplied = contractSnapshotFrom(currentContract);
    const actual = contractSnapshotFrom(parsed);
    if (canonicalJson(supplied) !== canonicalJson(actual)) {
      throwGate('current_contract_mismatch', '传入的 currentContract 与当前设计原件解析结果不一致。', {
        failures: ['current_contract_mismatch'],
      });
    }
  }
  return { contract: parsed, designSourceSha256: designSha256, absPath, sourceText: bytes.toString('utf8') };
}

async function readReviewReceiptsFromRepo(repoReal) {
  const reviewsDir = path.join(repoReal, 'artifacts', 'reviews');
  let entries;
  try {
    entries = await readdir(reviewsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const receipts = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.review.json')) continue;
    const absPath = path.join(reviewsDir, entry.name);
    let stat;
    try {
      stat = await lstat(absPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    try {
      const parsed = JSON.parse(await readFile(absPath, 'utf8'));
      if (isPlainObject(parsed)) receipts.push(parsed);
    } catch {}
  }
  return receipts;
}

async function loadStage2ReviewReceipts(repoReal, provided) {
  if (!provided) return readReviewReceiptsFromRepo(repoReal);
  if (!Array.isArray(provided)) return [provided].filter(isPlainObject);
  const receipts = [];
  for (const item of provided) {
    if (isPlainObject(item)) {
      receipts.push(item);
    } else if (isNonEmptyString(item)) {
      const candidate = path.isAbsolute(item) ? item : path.resolve(repoReal, ...String(item).split('/'));
      try {
        const stat = await lstat(candidate);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const parsed = JSON.parse(await readFile(candidate, 'utf8'));
        if (isPlainObject(parsed)) receipts.push(parsed);
      } catch {}
    }
  }
  return receipts;
}

function normalizeRepoTargetPath(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function findStage2PassReceipt(receipts, designSourceSha256) {
  const failures = [];
  const expectedSha = normalizeHex(designSourceSha256);
  for (const receipt of receipts || []) {
    if (!isPlainObject(receipt)) continue;
    if (String(receipt.verdict || '').trim().toUpperCase() !== 'PASS') continue;
    const targets = Array.isArray(receipt.targets) ? receipt.targets : [];
    const target = targets.find(item =>
      isPlainObject(item)
      && normalizeRepoTargetPath(item.path) === DESIGN_DOC_REL_PATH
      && normalizeHex(item.sha256) === expectedSha);
    if (!target) continue;
    const fileVerdicts = Array.isArray(receipt.fileVerdicts) ? receipt.fileVerdicts : [];
    const verdict = fileVerdicts.find(item =>
      isPlainObject(item) && normalizeRepoTargetPath(item.path) === DESIGN_DOC_REL_PATH);
    if (verdict) {
      if (String(verdict.verdict || '').trim().toUpperCase() !== 'PASS') continue;
      if (verdict.blockingCount !== undefined && verdict.blockingCount !== 0) continue;
    }
    return { ok: true, receipt, failures: [] };
  }
  failures.push('stage2_review_receipt_missing_or_mismatch');
  return { ok: false, receipt: null, failures };
}

function readWorktreeBaselineSync(repoReal) {
  const absPath = path.join(repoReal, ...BASELINE_REL_PATH.split('/'));
  let stat;
  try {
    stat = lstatSync(absPath);
  } catch {
    return { exists: false, doc: null, hash: null, failures: ['worktree_baseline_missing'] };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, doc: null, hash: null, failures: ['worktree_baseline_unsafe_file'] };
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(absPath, 'utf8'));
  } catch {
    return { exists: true, doc: null, hash: null, failures: ['worktree_baseline_invalid_json'] };
  }
  const validation = validateBaselineDocument(doc);
  if (!validation.ok) {
    return { exists: true, doc, hash: null, failures: ['worktree_baseline_invalid', ...validation.failures] };
  }
  return { exists: true, doc, hash: canonicalBaselineHash(doc), failures: [] };
}


export async function evaluateBaselineAndContractGate({
  repoRoot = DEFAULT_REPO_ROOT,
  runtimeDir = null,
  currentContract = null,
  currentGateCodeDigest = null,
  currentDesignSha256 = null,
  stage2ReviewReceipts = null,
  designPath = null,
} = {}) {
  try {
    const repoReal = normalizeRepoRealSync(repoRoot);
    const design = readDesignSourceSync(repoReal, { designPath, currentContract, currentDesignSha256 });
    const contractDigests = design.contract.contractDigests;
    const gateDigest = currentGateCodeDigest
      ? normalizeHex(currentGateCodeDigest)
      : computeGateCodeDigest(repoReal);
    if (!isHex64(gateDigest)) {
      throwGate('gate_code_digest_invalid', 'currentGateCodeDigest 必须为 SHA-256 十六进制摘要。', {
        failures: ['gate_code_digest_invalid'],
      });
    }
    const headState = readHeadBaselineStateSync(repoReal);

    // bootstrap 模式：忽略工作树候选基线，不做不一致拦截
    if (headState.bootstrap) {
      const receipts = await loadStage2ReviewReceipts(repoReal, stage2ReviewReceipts);
      const receiptCheck = findStage2PassReceipt(receipts, design.designSourceSha256);
      const failures = [];
      if (!receiptCheck.ok) failures.push(...receiptCheck.failures);
      return {
        ok: failures.length === 0,
        mode: 'bootstrap',
        bootstrapMode: true,
        baselineMode: 'bootstrap',
        classification: 'class-a',
        classificationReasons: ['bootstrap_empty_contract'],
        baselineSignoffDigest: NOT_APPLICABLE,
        headBaselineDigest: BOOTSTRAP_MARKER,
        headBaselineHash: null,
        previousBaselineDigest: NOT_APPLICABLE,
        currentContractDigests: contractDigests,
        currentGateCodeDigest: gateDigest,
        designSourceSha256: design.designSourceSha256,
        currentDesignSha256: design.designSourceSha256,
        relaxationDiffDigest: null,
        stage2ReviewReceipt: receiptCheck.receipt,
        worktreeBaseline: { exists: false, matchesHead: false, hash: null, ignoredInBootstrap: true },
        failures,
      };
    }

    const failures = [];
    const headBaseline = headState.headBaseline;
    const headBaselineHash = headState.headBaselineDigest;

    // 1. 工作树基线与 HEAD 一致性
    const worktreeBaseline = readWorktreeBaselineSync(repoReal);
    let worktreeMatchesHead = false;
    if (!worktreeBaseline.exists) {
      failures.push('worktree_baseline_deleted');
    } else if (worktreeBaseline.failures.length > 0) {
      failures.push(...worktreeBaseline.failures);
    } else {
      worktreeMatchesHead = canonicalJson(worktreeBaseline.doc) === canonicalJson(headBaseline);
      if (!worktreeMatchesHead) {
        const expectedWorktreeHash = worktreeBaseline.hash;
        if (normalizeHex(worktreeBaseline.doc?.previousBaselineDigest) !== headBaselineHash) {
          failures.push('worktree_baseline_previous_digest_mismatch');
        }
        // 先计算差异分诊需要的 relaxationDiffDigest（后续也会用于 Class A）
        const triage = classifyContractTightening({
          baseline: headBaseline,
          currentContract: design.contract,
          baselineGateCodeDigest: headBaseline.gateCodeDigest,
          currentGateCodeDigest: gateDigest,
        });
        const relaxationDiffDigest = triage.classification === 'class-a'
          ? digestCanonical(computeContractRelaxationDiff({
            baseline: headBaseline,
            currentContract: design.contract,
            baselineGateCodeDigest: headBaseline.gateCodeDigest,
            currentGateCodeDigest: gateDigest,
          }))
          : NOT_APPLICABLE;
        const stubRead = await readApprovalStub(runtimeDir, BASELINE_FINAL_SIGNOFF_STUB_KIND);
        if (!stubRead.exists) {
          failures.push('worktree_baseline_mismatch_unsigned');
          failures.push('baseline_final_signoff_stub_missing');
        } else {
          const stubValidation = validateApprovalStub(stubRead.stub, {
            kind: BASELINE_FINAL_SIGNOFF_STUB_KIND,
            headBaselineDigest: headBaselineHash,
            candidateBaselineSignoffDigest: expectedWorktreeHash,
            designSourceSha256: design.designSourceSha256,
            gateCodeDigest: gateDigest,
            contractDigests,
            relaxationDiffDigest,
          });
          if (!stubValidation.ok) {
            failures.push('worktree_baseline_mismatch_unsigned');
            failures.push('baseline_final_signoff_stub_invalid');
            failures.push(...stubValidation.failures);
          }
        }
      }
    }

    // 2. 差异分诊：HEAD B0 与当前设计契约比较
    const triage = classifyContractTightening({
      baseline: headBaseline,
      currentContract: design.contract,
      baselineGateCodeDigest: headBaseline.gateCodeDigest,
      currentGateCodeDigest: gateDigest,
    });
    const relaxationDiffDigest = triage.classification === 'class-a'
      ? digestCanonical(computeContractRelaxationDiff({
        baseline: headBaseline,
        currentContract: design.contract,
        baselineGateCodeDigest: headBaseline.gateCodeDigest,
        currentGateCodeDigest: gateDigest,
      }))
      : null;
    let stage2ReviewReceipt = null;

    if (triage.classification === 'class-a') {
      const receipts = await loadStage2ReviewReceipts(repoReal, stage2ReviewReceipts);
      const receiptCheck = findStage2PassReceipt(receipts, design.designSourceSha256);
      stage2ReviewReceipt = receiptCheck.receipt;
      if (!receiptCheck.ok) failures.push(...receiptCheck.failures);
      const stubRead = await readApprovalStub(runtimeDir, CONTRACT_RELAXATION_STUB_KIND);
      if (!stubRead.exists) {
        failures.push('relaxation_approval_stub_missing');
      } else {
        const validation = validateApprovalStub(stubRead.stub, {
          kind: CONTRACT_RELAXATION_STUB_KIND,
          headBaselineDigest: headBaselineHash,
          designSourceSha256: design.designSourceSha256,
          gateCodeDigest: gateDigest,
          contractDigests,
          relaxationDiffDigest,
        });
        if (!validation.ok) {
          failures.push('relaxation_approval_stub_invalid');
          failures.push(...validation.failures);
        }
      }
    }

    return {
      ok: failures.length === 0,
      mode: 'head-baseline',
      bootstrapMode: false,
      baselineMode: 'head-baseline',
      classification: triage.classification,
      classificationReasons: triage.reasons,
      contractChanged: triage.changed,
      activeInStatesChanged: triage.activeInStatesChanged,
      baselineSignoffDigest: headBaselineHash,
      headBaselineDigest: headBaselineHash,
      headBaselineHash,
      previousBaselineDigest: headBaselineHash,
      currentContractDigests: contractDigests,
      currentGateCodeDigest: gateDigest,
      designSourceSha256: design.designSourceSha256,
      currentDesignSha256: design.designSourceSha256,
      relaxationDiffDigest,
      stage2ReviewReceipt,
      worktreeBaseline: {
        exists: worktreeBaseline.exists,
        matchesHead: worktreeMatchesHead,
        hash: worktreeBaseline.hash,
      },
      failures: [...new Set(failures)],
    };
  } catch (error) {
    if (error instanceof GateError) {
      return {
        ok: false,
        mode: null,
        bootstrapMode: false,
        baselineMode: null,
        classification: null,
        baselineSignoffDigest: null,
        headBaselineDigest: null,
        currentContractDigests: null,
        currentGateCodeDigest: currentGateCodeDigest ? normalizeHex(currentGateCodeDigest) : null,
        designSourceSha256: currentDesignSha256 ? normalizeHex(currentDesignSha256) : null,
        failures: error.failures,
        code: error.code,
        statusCode: error.statusCode,
        error: error.message,
      };
    }
    return {
      ok: false,
      mode: null,
      bootstrapMode: false,
      baselineMode: null,
      classification: null,
      baselineSignoffDigest: null,
      headBaselineDigest: null,
      currentContractDigests: null,
      currentGateCodeDigest: currentGateCodeDigest ? normalizeHex(currentGateCodeDigest) : null,
      designSourceSha256: currentDesignSha256 ? normalizeHex(currentDesignSha256) : null,
      failures: ['baseline_gate_evaluation_failed'],
      code: 'BASELINE_GATE_EVALUATION_FAILED',
      statusCode: 409,
      error: error.message,
    };
  }
}
