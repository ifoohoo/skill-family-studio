// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 物理信息隔离的无先验盲测（blindwalk）与双夹具文档可用性会话制备及 sft-runs.json 归档模块。

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';

const VALID_MODES = new Set(['blindwalk_zero_prior', 'doc_usability']);
const VALID_VERDICTS = new Set(['PASS', 'FAIL', 'BLOCKED']);

function makeErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

/**
 * 创建严格物理隔离源码目录的 mkdtemp 空工作区（仅放入目标预览 URL、任务清单，及 doc_usability 模式下的 USER-GUIDE.md 副本）。
 */
export async function prepareIsolatedUsabilityWorkspace({
  repoReal,
  mode = 'blindwalk_zero_prior',
  previewUrl = '',
  taskBrief = '',
} = {}) {
  const normMode = mode === 'doc-usability' || mode === 'doc_usability' ? 'doc_usability' : 'blindwalk_zero_prior';
  const cleanMode = VALID_MODES.has(normMode) ? normMode : 'blindwalk_zero_prior';
  const cleanUrl = String(previewUrl || '').trim();
  if (cleanUrl && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{2,5})?(?:\/[^\s]*)?$/i.test(cleanUrl)) {
    throw makeErr(400, 'INVALID_PREVIEW_URL', '仅允许传入本地回环预览地址（http://127.0.0.1:<port> 或 localhost）。');
  }
  const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
  const isolatedDir = await mkdtemp(join(tmpdir(), `studio-${cleanMode}-`));

  let guideSha256 = null;
  const exposedFiles = [];
  if (cleanMode === 'doc_usability') {
    const guideSrc = existsSync(join(absRepo, 'docs', 'USER-GUIDE.md'))
      ? join(absRepo, 'docs', 'USER-GUIDE.md')
      : (existsSync(join(absRepo, 'README.md')) ? join(absRepo, 'README.md') : null);
    if (guideSrc) {
      const destName = guideSrc.endsWith('USER-GUIDE.md') ? 'USER-GUIDE.md' : 'README.md';
      const dest = join(isolatedDir, destName);
      await copyFile(guideSrc, dest);
      exposedFiles.push(destName);
      guideSha256 = createHash('sha256').update(await readFile(dest)).digest('hex');
    }
  }

  const prompt = [
    cleanMode === 'blindwalk_zero_prior'
      ? '你正在物理隔离的无先验工作目录中执行【零先验用户体验盲测】，严禁读取项目源码或架构文档。'
      : '你正在物理隔离的工作目录中执行【照文档可用性验证】，仅可参照本目录中的公开使用说明在浏览器实操。',
    ...(cleanUrl ? [`本地预览地址：${cleanUrl}`] : []),
    ...(taskBrief ? [`走查目标：${String(taskBrief).trim().slice(0, 600)}`] : []),
    '请记录每一步点击前预期与点击后真实感知差异，按 P0/P1/P2 分级汇总发现并给出 PASS / FAIL 裁决。',
  ].join('\n\n');

  return {
    ok: true,
    mode: cleanMode,
    isolatedWorkDir: isolatedDir,
    addDirs: [isolatedDir],
    exposedFiles,
    sourceCodeIsolated: true,
    guideSha256,
    prompt,
  };
}

export async function recordIsolatedUsabilityRun({
  repoReal,
  mode = 'blindwalk_zero_prior',
  verdict = 'PASS',
  p0Count = 0,
  p1Count = 0,
  summary = '',
  skillMdSha256 = null,
  uiSourceDigest = null,
  guideSha256 = null,
  hitlConfirmed = false,
} = {}) {
  if (hitlConfirmed !== true) {
    throw makeErr(400, 'HITL_CONFIRMATION_REQUIRED', '写入仓内测试运行收据需要人工确认（hitlConfirmed: true）。');
  }
  const normMode = mode === 'doc-usability' || mode === 'doc_usability' ? 'doc_usability' : 'blindwalk_zero_prior';
  const cleanMode = VALID_MODES.has(normMode) ? normMode : 'blindwalk_zero_prior';
  const cleanVerdict = String(verdict || '').trim().toUpperCase();
  if (!VALID_VERDICTS.has(cleanVerdict)) {
    throw makeErr(400, 'INVALID_VERDICT', `无效的盲测裁决："${cleanVerdict}"。`);
  }
  const p0 = Math.max(0, Number(p0Count) || 0);
  const p1 = Math.max(0, Number(p1Count) || 0);
  if (cleanVerdict === 'PASS' && (p0 > 0 || p1 > 0)) {
    throw makeErr(409, 'PASS_WITH_OPEN_FINDINGS', '存在未清零的 P0 或 P1 发现时禁止登记为 PASS。');
  }

  const absRepo = await realpath(resolve(repoReal)).catch(() => resolve(repoReal));
  const relPath = 'artifacts/tests/sft-runs.json';
  const entry = {
    runId: `${cleanMode}-${Date.now().toString(36)}`,
    layer: cleanMode === 'blindwalk_zero_prior' ? 'ux-cognitive' : 'doc-usability',
    coverageClass: 'indirect',
    verdict: cleanVerdict,
    p0Count: p0,
    p1Count: p1,
    summary: String(summary || '').trim().slice(0, 600),
    bindings: {
      ...(skillMdSha256 ? { skillMdSha256: String(skillMdSha256).slice(0, 64) } : {}),
      ...(uiSourceDigest ? { uiSourceDigest: String(uiSourceDigest).slice(0, 64) } : {}),
      ...(guideSha256 ? { guideSha256: String(guideSha256).slice(0, 64) } : {}),
    },
    recordedAt: new Date().toISOString(),
  };

  await defaultWriteLeaseManager.withWriteLease(
    absRepo,
    async () => {
      const fullPath = join(absRepo, relPath);
      let doc = { schemaVersion: 1, runs: [] };
      if (existsSync(fullPath)) {
        try {
          const parsed = JSON.parse(await readFile(fullPath, 'utf8'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            doc = { ...parsed, runs: Array.isArray(parsed.runs) ? [...parsed.runs] : [] };
          }
        } catch {}
      }
      doc.runs.push(entry);
      await mkdir(join(absRepo, 'artifacts', 'tests'), { recursive: true });
      await writeFileAtomic(absRepo, relPath, `${JSON.stringify(doc, null, 2)}\n`);
    },
    { owner: 'blindwalk:record-run' },
  );

  return { ok: true, relPath, entry };
}
