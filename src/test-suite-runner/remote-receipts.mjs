// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU022
// @scenario S-027
// 隔离远端测试收据解析、仓外原子存储与三绑定间接证据评估（永不触碰本机签名收据链）

import { execFile } from 'node:child_process';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { computePathDigest } from '../runtime-store.mjs';
import { makeHttpError, readJsonSafeNoFollow } from './shared.mjs';

const execFileAsync = promisify(execFile);

export const REMOTE_RECOMMENDED_COMMAND = 'pytest -o junit_family=xunit1 --junitxml=remote-junit.xml';
const MAX_REMOTE_PAYLOAD_BYTES = 2 * 1024 * 1024;

function normalizeRelFilePath(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

function extractXmlAttr(attrText, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrText);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

/**
 * 纯文本有界解析 JUnit XML 或 SFT JSON 远端收据。
 * 严禁解析 DOCTYPE / ENTITY（零 XXE）；覆盖文件仅严格读取 testcase 的 file 属性（不凭 classname 猜路径）。
 */
export function parseRemoteReceiptPayload({ format = 'junit_xml', content = '' } = {}) {
  const fmt = String(format || 'junit_xml').trim().toLowerCase();
  const raw = String(content ?? '');
  if (!raw.trim()) {
    throw makeHttpError(400, '远端测试收据内容不能为空。', 'EMPTY_REMOTE_RECEIPT');
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_REMOTE_PAYLOAD_BYTES) {
    throw makeHttpError(413, '远端测试收据体积超过 2MB 上限，已拒绝解析。', 'REMOTE_RECEIPT_TOO_LARGE');
  }

  if (fmt === 'junit_xml') {
    if (/<!(?:DOCTYPE|ENTITY)\b/i.test(raw)) {
      throw makeHttpError(400, '安全守卫拒绝包含 DOCTYPE 或 ENTITY 声明的 XML 载荷。', 'UNSAFE_XML_DTD');
    }
    const coveredSet = new Set();
    let total = 0;
    let failed = 0;
    let skipped = 0;

    // 匹配自闭合或成对 <testcase ...> 标签
    const tcRe = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gi;
    let m;
    while ((m = tcRe.exec(raw)) !== null) {
      total += 1;
      const attrs = m[1] || '';
      const body = m[2] || '';
      const fileAttr = normalizeRelFilePath(extractXmlAttr(attrs, 'file'));
      if (fileAttr) coveredSet.add(fileAttr);
      if (/<(?:failure|error)\b/i.test(body)) {
        failed += 1;
      } else if (/<skipped\b/i.test(body)) {
        skipped += 1;
      }
    }

    if (total === 0) {
      // 检查是否至少有有效的 <testsuite tests="..."> 声明
      const suiteM = /<testsuite\b([^>]*)>/i.exec(raw);
      if (!suiteM) {
        throw makeHttpError(400, '未在内容中识别到有效的 JUnit XML（缺少 <testcase> 或 <testsuite>）。', 'INVALID_REMOTE_RECEIPT');
      }
      const attrs = suiteM[1] || '';
      total = Number(extractXmlAttr(attrs, 'tests') || 0) || 0;
      failed = (Number(extractXmlAttr(attrs, 'failures') || 0) || 0)
        + (Number(extractXmlAttr(attrs, 'errors') || 0) || 0);
      skipped = Number(extractXmlAttr(attrs, 'skipped') || 0) || 0;
    }

    const passed = Math.max(0, total - failed - skipped);
    const status = (total > 0 && failed === 0) ? 'passed' : 'failed';
    return {
      format: 'junit_xml',
      total,
      passed,
      failed,
      skipped,
      status,
      coveredFiles: [...coveredSet].sort((a, b) => a.localeCompare(b)),
    };
  }

  if (fmt === 'sft_json') {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw makeHttpError(400, '无法解析 SFT JSON 远端收据（JSON 语法无效）。', 'INVALID_REMOTE_RECEIPT');
    }
    if (!parsed || typeof parsed !== 'object') {
      throw makeHttpError(400, 'SFT JSON 远端收据必须是 JSON 对象。', 'INVALID_REMOTE_RECEIPT');
    }
    const runObj = (Array.isArray(parsed.runs) && parsed.runs.length > 0)
      ? parsed.runs[parsed.runs.length - 1]
      : parsed;
    const items = Array.isArray(runObj?.items) ? runObj.items : [];
    const coveredSet = new Set();
    if (Array.isArray(runObj?.coveredFiles)) {
      for (const f of runObj.coveredFiles) {
        const norm = normalizeRelFilePath(f);
        if (norm) coveredSet.add(norm);
      }
    }
    let passed = Number(runObj?.passed ?? runObj?.summary?.passedCount ?? 0) || 0;
    let failed = Number(runObj?.failed ?? runObj?.summary?.failedCount ?? 0) || 0;
    let skipped = Number(runObj?.skipped ?? runObj?.summary?.skippedCount ?? 0) || 0;
    let total = Number(runObj?.total ?? runObj?.summary?.executedTotal ?? 0) || 0;

    if (items.length > 0) {
      let iPass = 0;
      let iFail = 0;
      let iSkip = 0;
      for (const it of items) {
        const st = String(it?.status || it?.verdict || it?.outcome || '').toLowerCase();
        if (st === 'passed' || st === 'pass' || st === 'ok') iPass += 1;
        else if (st === 'failed' || st === 'fail' || st === 'error') iFail += 1;
        else if (st === 'skipped' || st === 'skip') iSkip += 1;
        const cand = normalizeRelFilePath(it?.file || it?.path || it?.target);
        if (cand && /\.(?:py|mjs|cjs|js|ts)$/i.test(cand)) coveredSet.add(cand);
      }
      if (total === 0) {
        passed = iPass;
        failed = iFail;
        skipped = iSkip;
        total = items.length;
      }
    }
    if (total === 0) total = passed + failed + skipped;
    const rawVerdict = String(runObj?.status || runObj?.overallStatus || runObj?.verdict || '').toLowerCase();
    const isPassed = failed === 0 && (total > 0 || ['passed', 'pass', 'all_required_passed'].includes(rawVerdict));
    return {
      format: 'sft_json',
      total,
      passed,
      failed,
      skipped,
      status: isPassed ? 'passed' : 'failed',
      coveredFiles: [...coveredSet].sort((a, b) => a.localeCompare(b)),
    };
  }

  throw makeHttpError(400, `不支持的远端收据格式 "${format}"，仅支持 junit_xml 或 sft_json。`, 'UNSUPPORTED_REMOTE_FORMAT');
}

export async function inspectRepoGitHeadAndCleanState(repoReal) {
  try {
    const { stdout: headOut } = await execFileAsync(
      'git',
      ['--no-optional-locks', 'rev-parse', 'HEAD'],
      { cwd: repoReal, timeout: 3000 },
    );
    const headSha = String(headOut || '').trim().toLowerCase();
    const { stdout: statusOut } = await execFileAsync(
      'git',
      ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
      { cwd: repoReal, timeout: 3000 },
    );
    const trackedTreeClean = String(statusOut || '').trim().length === 0;
    return { isGitRepo: Boolean(headSha), headSha: headSha || null, trackedTreeClean };
  } catch {
    return { isGitRepo: false, headSha: null, trackedTreeClean: false };
  }
}

function commitMatchesGitHead(reportedSha, localHeadSha) {
  const rep = String(reportedSha || '').trim().toLowerCase();
  const head = String(localHeadSha || '').trim().toLowerCase();
  if (!rep || !head || !/^[0-9a-f]{7,40}$/.test(rep) || !/^[0-9a-f]{7,40}$/.test(head)) {
    return false;
  }
  return head === rep || head.startsWith(rep);
}

/**
 * 按 P0-B 三绑定校验远端收据：
 * 1) 收据状态为 passed（零失败）
 * 2) 导入者自报 commitSha 与本机 git HEAD 一致，且本机无任何已跟踪文件未提交改动
 * 3) 收据通过显式 file 路径覆盖当前仓库发现的全部 Python 测试脚本
 */
export async function evaluateRemoteReceiptBinding({
  storedReceipt,
  repoReal,
  discoveredPythonFiles = [],
} = {}) {
  if (!storedReceipt || typeof storedReceipt !== 'object') return null;

  const git = await inspectRepoGitHeadAndCleanState(repoReal);
  const coveredSet = new Set(Array.isArray(storedReceipt.coveredFiles) ? storedReceipt.coveredFiles : []);
  const pyList = Array.isArray(discoveredPythonFiles) ? discoveredPythonFiles : [];
  const missingFiles = pyList.filter(p => !coveredSet.has(p));
  const coversAllPythonFiles = pyList.length > 0 && missingFiles.length === 0;
  const commitMatchesHead = commitMatchesGitHead(storedReceipt.commitSha, git.headSha);
  const trackedTreeClean = Boolean(git.isGitRepo && git.trackedTreeClean);
  const passed = storedReceipt.status === 'passed' && Number(storedReceipt.failed || 0) === 0;

  let staleReason = null;
  if (!passed) {
    staleReason = `远端测试收据存在失败项（失败 ${Number(storedReceipt.failed || 0)} 项）`;
  } else if (!git.isGitRepo) {
    staleReason = '当前目录不是有效的 Git 仓库，无法校验远端提交与本机 HEAD 一致性';
  } else if (!commitMatchesHead) {
    staleReason = '导入者自报 Commit SHA 与本机当前 Git HEAD 不一致（仅作参考摘要）';
  } else if (!trackedTreeClean) {
    staleReason = '本机存在未提交的已跟踪文件改动，请先提交并保持干净工作树后再核验远端收据';
  } else if (pyList.length === 0) {
    staleReason = '当前仓库未发现 Python 测试脚本，远端收据仅作参考记录';
  } else if (!coversAllPythonFiles) {
    staleReason = `远端收据未通过 file 属性覆盖全部 Python 测试脚本（缺少 ${missingFiles.length} 个，建议使用 ${REMOTE_RECOMMENDED_COMMAND}）`;
  }

  const verifiedIndirect = Boolean(passed && commitMatchesHead && trackedTreeClean && coversAllPythonFiles);

  return {
    provenance: 'remote',
    format: storedReceipt.format || 'junit_xml',
    originHost: storedReceipt.originHost || '',
    commitSha: storedReceipt.commitSha || '',
    localHeadSha: git.headSha,
    trackedTreeClean,
    commitMatchesHead,
    coversAllPythonFiles,
    missingFiles: missingFiles.slice(0, 20),
    coveredFilesCount: coveredSet.size,
    discoveredPythonCount: pyList.length,
    command: storedReceipt.command || REMOTE_RECOMMENDED_COMMAND,
    importedAt: storedReceipt.importedAt || null,
    status: storedReceipt.status || 'failed',
    total: Number(storedReceipt.total || 0),
    passed: Number(storedReceipt.passed || 0),
    failed: Number(storedReceipt.failed || 0),
    skipped: Number(storedReceipt.skipped || 0),
    verifiedIndirect,
    staleReason,
  };
}

async function resolveRemoteReceiptPath(repoReal, runtimeDir) {
  const normRepoReal = await realpath(resolve(String(repoReal))).catch(() => resolve(String(repoReal)));
  const rtBase = resolve(String(runtimeDir));
  const repoDigest = computePathDigest(normRepoReal);
  const remoteDir = join(rtBase, 'test-runs', 'remote');
  return { normRepoReal, rtBase, remoteDir, filePath: join(remoteDir, `${repoDigest}.json`) };
}

export async function saveRemoteTestReceipt({
  repoReal,
  runtimeDir,
  format = 'junit_xml',
  content = '',
  originHost = '',
  commitSha = '',
  command = REMOTE_RECOMMENDED_COMMAND,
  discoveredPythonFiles = [],
} = {}) {
  if (!runtimeDir) {
    throw makeHttpError(500, '缺少工作台运行目录，无法保存远端测试收据。', 'RUNTIME_DIR_MISSING');
  }
  const parsed = parseRemoteReceiptPayload({ format, content });
  const stored = {
    schemaVersion: 1,
    provenance: 'remote',
    format: parsed.format,
    originHost: String(originHost || '').trim().slice(0, 120),
    commitSha: String(commitSha || '').trim().slice(0, 64),
    command: String(command || REMOTE_RECOMMENDED_COMMAND).trim().slice(0, 300),
    importedAt: new Date().toISOString(),
    status: parsed.status,
    total: parsed.total,
    passed: parsed.passed,
    failed: parsed.failed,
    skipped: parsed.skipped,
    coveredFiles: parsed.coveredFiles,
  };

  const { normRepoReal, remoteDir, filePath } = await resolveRemoteReceiptPath(repoReal, runtimeDir);
  await mkdir(remoteDir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpFile, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
  await rename(tmpFile, filePath);

  return evaluateRemoteReceiptBinding({
    storedReceipt: stored,
    repoReal: normRepoReal,
    discoveredPythonFiles,
  });
}

export async function readEvaluatedRemoteTestReceipt({
  repoReal,
  runtimeDir,
  discoveredPythonFiles = [],
} = {}) {
  if (!runtimeDir) return null;
  const { normRepoReal, rtBase, filePath } = await resolveRemoteReceiptPath(repoReal, runtimeDir);
  const stored = await readJsonSafeNoFollow(rtBase, filePath);
  if (!stored) return null;
  return evaluateRemoteReceiptBinding({
    storedReceipt: stored,
    repoReal: normRepoReal,
    discoveredPythonFiles,
  });
}
