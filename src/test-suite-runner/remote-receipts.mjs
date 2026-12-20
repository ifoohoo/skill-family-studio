// @requirement REQ-STUDIO-019
// @feature STU005
// @feature STU022
// @scenario S-027
// 隔离远端测试收据解析、仓外原子存储与三绑定间接证据评估（永不触碰本机签名收据链）

import { execFile } from 'node:child_process';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { computePathDigest } from '../runtime-store.mjs';
import { makeHttpError, readJsonSafeNoFollow } from './shared.mjs';

const execFileAsync = promisify(execFile);

export const REMOTE_RECOMMENDED_COMMAND = 'pytest -o junit_family=xunit1 --junitxml=remote-junit.xml';
const MAX_REMOTE_PAYLOAD_BYTES = 2 * 1024 * 1024;
const MAX_REMOTE_FAILED_CASES = 30;
const MAX_FAILURE_MESSAGE_CHARS = 400;
const MAX_FAILURE_TRACE_CHARS = 1200;

function normalizeRelFilePath(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) {
    return null;
  }
  return clean;
}

function decodeXmlEntitiesSinglePass(raw) {
  return String(raw || '').replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (_m, ent) => {
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'amp') return '&';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    const cp = ent.startsWith('#x')
      ? Number.parseInt(ent.slice(2), 16)
      : Number.parseInt(ent.slice(1), 10);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
      return '';
    }
    if (cp < 0x20 && cp !== 0x09 && cp !== 0x0A && cp !== 0x0D) {
      return '';
    }
    try {
      return String.fromCodePoint(cp);
    } catch {
      return '';
    }
  });
}

function decodeXmlText(raw) {
  const src = String(raw || '');
  if (!src) return '';
  let out = '';
  let cursor = 0;
  const cdataRe = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let m;
  while ((m = cdataRe.exec(src)) !== null) {
    if (m.index > cursor) {
      out += decodeXmlEntitiesSinglePass(src.slice(cursor, m.index));
    }
    out += m[1];
    cursor = m.index + m[0].length;
  }
  if (cursor < src.length) {
    out += decodeXmlEntitiesSinglePass(src.slice(cursor));
  }
  return out;
}

function normalizeFailedCaseEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || raw.title || '').trim().slice(0, 180);
  const classname = String(raw.classname || raw.suite || '').trim().slice(0, 180);
  const file = normalizeRelFilePath(raw.file || raw.path) || '';
  const type = String(raw.type || raw.errorType || 'failure').trim().slice(0, 80);
  const message = String(raw.message || raw.errorSummary || '').trim().slice(0, MAX_FAILURE_MESSAGE_CHARS);
  const trace = String(raw.trace || raw.stack || raw.body || '').trim().slice(0, MAX_FAILURE_TRACE_CHARS);
  if (!name && !message && !trace) return null;
  return { name: name || '未命名用例', classname, file, type, message, trace };
}

function extractXmlAttr(attrText, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrText);
  return m ? decodeXmlEntitiesSinglePass(m[1] ?? m[2] ?? '') : '';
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
    const failedCases = [];
    let failedCasesTruncated = false;
    let total = 0;
    let failed = 0;
    let skipped = 0;

    // 扫描全部 <testsuite> 声明（词边界 \b 避免匹配 <testsuites>）；仅在全文无 <testsuite> 时回退 <testsuites>
    const suiteRe = /<testsuite\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(\/?)>/gi;
    const collectSuites = (re) => {
      const out = [];
      re.lastIndex = 0;
      let sm;
      while ((sm = re.exec(raw)) !== null) {
        out.push({ attrs: sm[1] || '', selfClosing: sm[2] === '/' });
      }
      return out;
    };
    let suites = collectSuites(suiteRe);
    if (!/<testsuite\b/i.test(raw) && /<testsuites\b/i.test(raw)) {
      suites = collectSuites(/<testsuites\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(\/?)>/gi);
    }
    if (suites.some(s => !s.selfClosing) && !/<\/testsuite>/i.test(raw)) {
      throw makeHttpError(400, 'JUnit XML 缺少闭合 </testsuite> 标签，疑似内容被截断。', 'TRUNCATED_JUNIT_XML');
    }
    let declaredTests = 0;
    let declaredFailures = 0;
    let hasDeclaredTests = false;
    let hasDeclaredFailures = false;
    for (const suite of suites) {
      const testsAttr = extractXmlAttr(suite.attrs, 'tests');
      if (testsAttr !== '') {
        hasDeclaredTests = true;
        declaredTests += Number(testsAttr) || 0;
      }
      const failuresAttr = extractXmlAttr(suite.attrs, 'failures');
      if (failuresAttr !== '') {
        hasDeclaredFailures = true;
        declaredFailures += Number(failuresAttr) || 0;
      }
      const errorsAttr = extractXmlAttr(suite.attrs, 'errors');
      if (errorsAttr !== '') {
        hasDeclaredFailures = true;
        declaredFailures += Number(errorsAttr) || 0;
      }
    }

    // 零回溯引号感知正则：防止属性内含 '>' 或 '/>' 提前截断导致假绿
    const tcRe = /<testcase\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/testcase>)/gi;
    const failRe = /<(failure|error)\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/(?:failure|error)>)/i;
    let m;
    while ((m = tcRe.exec(raw)) !== null) {
      total += 1;
      const attrs = m[1] || '';
      const body = m[2] || '';
      const fileAttr = normalizeRelFilePath(extractXmlAttr(attrs, 'file'));
      if (fileAttr) coveredSet.add(fileAttr);
      const failMatch = failRe.exec(body);
      if (failMatch) {
        failed += 1;
        if (failedCases.length < MAX_REMOTE_FAILED_CASES) {
          const failAttrs = failMatch[2] || '';
          const entry = normalizeFailedCaseEntry({
            name: extractXmlAttr(attrs, 'name'),
            classname: extractXmlAttr(attrs, 'classname'),
            file: fileAttr || '',
            type: extractXmlAttr(failAttrs, 'type') || failMatch[1],
            message: extractXmlAttr(failAttrs, 'message'),
            trace: decodeXmlText(failMatch[3] || ''),
          });
          if (entry) failedCases.push(entry);
        } else {
          failedCasesTruncated = true;
        }
      } else if (/<skipped\b/i.test(body)) {
        skipped += 1;
      }
    }

    if (hasDeclaredTests && declaredTests > 0 && total === 0) {
      throw makeHttpError(
        400,
        `JUnit XML 声明用例数（${declaredTests}）但缺少 <testcase> 明细，拒绝静默放行。`,
        'JUNIT_COUNT_MISMATCH',
      );
    }
    if (hasDeclaredTests && total > 0 && total !== declaredTests) {
      throw makeHttpError(
        400,
        `JUnit XML 声明用例数（${declaredTests}）与实际解析条数（${total}）不一致，疑似内容被截断。`,
        'JUNIT_COUNT_MISMATCH',
      );
    }
    if (hasDeclaredFailures && declaredFailures > failed) {
      throw makeHttpError(
        400,
        `JUnit XML 声明失败/错误数（${declaredFailures}）高于实际解析数（${failed}），拒绝放行。`,
        'JUNIT_COUNT_MISMATCH',
      );
    }

    if (total === 0) {
      if (suites.length === 0) {
        throw makeHttpError(400, '未在内容中识别到有效的 JUnit XML（缺少 <testcase> 或 <testsuite>）。', 'INVALID_REMOTE_RECEIPT');
      }
      const attrs = suites[0].attrs || '';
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
      failedCases,
      failedCasesTruncated,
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
    const failedCases = [];
    let failedCasesTruncated = false;
    const pushFailedCase = (cand) => {
      const norm = normalizeFailedCaseEntry(cand);
      if (!norm) return;
      if (failedCases.length < MAX_REMOTE_FAILED_CASES) failedCases.push(norm);
      else failedCasesTruncated = true;
    };
    if (Array.isArray(runObj?.failedCases)) {
      for (const fc of runObj.failedCases) pushFailedCase(fc);
    }
    if (Array.isArray(runObj?.failures)) {
      for (const fc of runObj.failures) pushFailedCase(fc);
    }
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
        else if (st === 'failed' || st === 'fail' || st === 'error') {
          iFail += 1;
          pushFailedCase({
            name: it?.name || it?.title || it?.id,
            classname: it?.suite || it?.classname || '',
            file: it?.file || it?.path || it?.target || '',
            type: it?.errorType || st,
            message: it?.message || it?.error || it?.reason || '',
            trace: it?.trace || it?.stack || it?.details || '',
          });
        } else if (st === 'skipped' || st === 'skip') iSkip += 1;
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
      failedCases,
      failedCasesTruncated,
    };
  }

  throw makeHttpError(400, `不支持的远端收据格式 "${format}"，仅支持 junit_xml 或 sft_json。`, 'UNSUPPORTED_REMOTE_FORMAT');
}

export async function inspectRepoGitHeadAndCleanState(repoReal) {
  try {
    const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
    const gitEnv = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(absRepo) };
    const { stdout: topOut } = await execFileAsync(
      'git',
      ['--no-optional-locks', 'rev-parse', '--show-toplevel'],
      { cwd: absRepo, env: gitEnv, timeout: 3000 },
    );
    const topReal = await realpath(resolve(String(topOut || '').trim())).catch(() => '');
    if (!topReal || topReal !== absRepo) {
      return { isGitRepo: false, headSha: null, trackedTreeClean: false };
    }
    const { stdout: headOut } = await execFileAsync(
      'git',
      ['--no-optional-locks', 'rev-parse', 'HEAD'],
      { cwd: absRepo, env: gitEnv, timeout: 3000 },
    );
    const headSha = String(headOut || '').trim().toLowerCase();
    const { stdout: statusOut } = await execFileAsync(
      'git',
      ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'],
      { cwd: absRepo, env: gitEnv, timeout: 3000 },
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
  const matchedPythonFiles = pyList.filter(p => coveredSet.has(p));
  const missingFiles = pyList.filter(p => !coveredSet.has(p));
  const coversAllPythonFiles = pyList.length > 0 && missingFiles.length === 0;
  const commitMatchesHead = commitMatchesGitHead(storedReceipt.commitSha, git.headSha);
  const trackedTreeClean = Boolean(git.isGitRepo && git.trackedTreeClean);
  const passed = storedReceipt.status === 'passed' && Number(storedReceipt.failed || 0) === 0;

  const staleReasons = [];
  if (!passed) {
    staleReasons.push(`远端测试收据存在失败项（失败 ${Number(storedReceipt.failed || 0)} 项）`);
  } else {
    if (!git.isGitRepo) {
      staleReasons.push('当前目录不是有效的 Git 仓库，无法校验远端提交与本机 HEAD 一致性');
    } else {
      if (!commitMatchesHead) {
        staleReasons.push('导入者自报提交与本机当前提交不一致，请同步最新代码后在远端重跑并重新导入');
      }
      if (!trackedTreeClean) {
        staleReasons.push('本机存在未提交的已跟踪文件改动（TDD 期间可暂作参考，最终交付需提交并保持干净工作树）');
      }
    }
    if (pyList.length === 0) {
      staleReasons.push('当前仓库未发现 Python 测试脚本，远端收据仅作参考记录');
    } else if (!coversAllPythonFiles) {
      if (coveredSet.size === 0 && Number(storedReceipt.total || 0) > 0) {
        staleReasons.push(`未在 <testcase> 中识别到显式 file 属性（请确认使用 ${REMOTE_RECOMMENDED_COMMAND}）`);
      } else {
        staleReasons.push(`仅覆盖 ${matchedPythonFiles.length}/${pyList.length} 个 Python 测试脚本（局部聚焦套件，尚缺 ${missingFiles.length} 个未覆盖脚本）`);
      }
    }
  }

  const verifiedIndirect = Boolean(passed && commitMatchesHead && trackedTreeClean && coversAllPythonFiles);
  const staleReason = verifiedIndirect ? null : (staleReasons.join('；') || null);
  const coverageScope = coversAllPythonFiles ? 'full' : (matchedPythonFiles.length > 0 ? 'partial' : 'none');

  return {
    provenance: 'remote',
    format: storedReceipt.format || 'junit_xml',
    originHost: storedReceipt.originHost || '',
    commitSha: storedReceipt.commitSha || '',
    localHeadSha: git.headSha,
    trackedTreeClean,
    commitMatchesHead,
    coversAllPythonFiles,
    coverageScope,
    matchedPythonCount: matchedPythonFiles.length,
    matchedFiles: matchedPythonFiles.slice(0, 20),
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
    failedCases: Array.isArray(storedReceipt.failedCases) ? storedReceipt.failedCases.slice(0, MAX_REMOTE_FAILED_CASES) : [],
    failedCasesTruncated: Boolean(storedReceipt.failedCasesTruncated),
    verifiedIndirect,
    staleReason,
    staleReasons,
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
    failedCases: parsed.failedCases || [],
    failedCasesTruncated: Boolean(parsed.failedCasesTruncated),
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
