// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// 入口 ①：探索对话 / 初始 SOP 草稿逆推执行器（隔离沙箱 scan + validate 与安全落盘）。

import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileContained, writeFileAtomic } from 'skill-family-harness-node';
import { sanitizePublicText } from '../markdown-render.mjs';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import {
  assertNoSymlinkAncestors,
  isContainedNonSymlinkFile,
  isRegularNonSymlink,
  maskWorkbenchValueDeep,
  normalizeRelPath,
  resolveStreamingProcessRunner,
  resolveWorkbenchOverlayDir,
  sanitizeSafeSegment,
} from './shared.mjs';
import { extractBusinessRolesFromText, stripInlineMarkdownForCandidate } from './sop-roles.mjs';
import {
  applyPreviewEditsAndRebuildFiles,
  buildBusinessPreviewModel,
  buildFallbackSopCandidates,
  extractSingleDocumentSemantics,
  summarizeReverseArtifacts,
} from './sop-preview.mjs';

async function resolveSopReverseScriptPath(repoReal, env = process.env) {
  const candidates = [];
  if (typeof env?.STUDIO_SOP_REVERSE_SCRIPT === 'string' && env.STUDIO_SOP_REVERSE_SCRIPT.trim()) {
    candidates.push(resolve(env.STUDIO_SOP_REVERSE_SCRIPT.trim()));
  }
  const home = homedir();
  candidates.push(
    join(home, '.gemini/config/plugins/artifact-user-story/skills/user-story/scripts/sop-reverse.mjs'),
    join(home, '.agents/skills/user-story/scripts/sop-reverse.mjs'),
    join(home, '.claude/skills/user-story/scripts/sop-reverse.mjs'),
  );
  if (repoReal) {
    const parentDir = dirname(repoReal);
    candidates.push(
      join(parentDir, 'artifact-user-story/skills/user-story/scripts/sop-reverse.mjs'),
    );
  }
  for (const cand of candidates) {
    if (await isRegularNonSymlink(cand)) return cand;
  }
  return null;
}

/**
 * 入口 ①：探索对话 / 初始 SOP 草稿逆推（先在临时隔离区 scan + validate，确认后再落盘至 artifacts/）。
 */
export async function runSopReverseEngineering({
  repoReal,
  inputPath = null,
  inputPaths = null,
  rawMarkdown = '',
  candidateId = 'ORIG-CAND-001',
  reqId = 'REQ-CAND-001',
  writeToRepo = false,
  targetSubdir = null,
  candidateEdits = null,
  excludedKeys = null,
  draftFilesOverlayDir = null,
  extraSecrets = [],
  env = process.env,
} = {}) {
  if (!repoReal) {
    throw Object.assign(new Error('缺少目标项目根目录，无法执行 SOP 草稿逆推。'), { statusCode: 400 });
  }
  const overlayReal = await resolveWorkbenchOverlayDir(draftFilesOverlayDir, {
    createIfMissing: Boolean(writeToRepo),
  });
  const safeOrig = sanitizeSafeSegment(candidateId, 'ORIG-CAND-001').toUpperCase();
  const safeReq = sanitizeSafeSegment(reqId, 'REQ-CAND-001').toUpperCase();
  const normalizedMultiPaths = Array.isArray(inputPaths)
    ? [...new Set(inputPaths.map(p => (p ? normalizeRelPath(p) : null)).filter(Boolean))]
    : [];
  const cleanInputPath = inputPath ? normalizeRelPath(inputPath) : (normalizedMultiPaths[0] || null);
  if (cleanInputPath && !normalizedMultiPaths.includes(cleanInputPath)) {
    normalizedMultiPaths.unshift(cleanInputPath);
  }
  const rawText = typeof rawMarkdown === 'string' ? rawMarkdown.trim() : '';

  if (normalizedMultiPaths.length === 0 && !rawText) {
    throw Object.assign(new Error('请粘贴探索对话/SOP 草稿文本，或选择一个仓库内 Markdown/SKILL.md 文件。'), { statusCode: 400 });
  }

  let inputContent = rawText;
  let inputDisplayPath = 'inbox/draft-sop.md';
  const sourceDocuments = [];
  const docSemantics = [];
  if (normalizedMultiPaths.length > 0) {
    const chunks = [];
    for (const relP of normalizedMultiPaths) {
      const readFromOverlay = overlayReal ? await isContainedNonSymlinkFile(overlayReal, relP) : false;
      const readRoot = readFromOverlay ? overlayReal : repoReal;
      if (!readFromOverlay && !(await isContainedNonSymlinkFile(repoReal, relP))) {
        throw Object.assign(new Error(`无法读取受审仓库内的输入文件（路径不存在或为符号链接）：${relP}`), { statusCode: 400 });
      }
      const part = await readFileContained(readRoot, relP, { encoding: 'utf8' });
      const firstH1 = part.split(/\r?\n/).find(l => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim() || '';
      const cleanName = relP.split('/').pop().replace(/\.[^.]+$/, '');
      const docMeta = {
        path: sanitizePublicText(relP),
        title: stripInlineMarkdownForCandidate(firstH1 || cleanName),
      };
      sourceDocuments.push(docMeta);
      docSemantics.push(extractSingleDocumentSemantics(part, docMeta));
      chunks.push(normalizedMultiPaths.length > 1 ? `<!-- source: ${relP} -->\n${part}` : part);
    }
    inputContent = chunks.join('\n\n---\n\n');
    inputDisplayPath = normalizedMultiPaths[0];
  } else if (rawText) {
    docSemantics.push(extractSingleDocumentSemantics(rawText, { path: inputDisplayPath, title: '草稿文本' }));
  }

  const stageDir = await mkdtemp(join(tmpdir(), 'sfs-sop-reverse-'));
  try {
    const stagedRelInput = cleanInputPath && !rawText ? cleanInputPath : 'drafts/input-sop.md';
    const stagedAbsInput = await assertNoSymlinkAncestors(stageDir, stagedRelInput);
    await mkdir(dirname(stagedAbsInput), { recursive: true });
    await writeFile(stagedAbsInput, inputContent.endsWith('\n') ? inputContent : `${inputContent}\n`, 'utf8');

    const candidateRelDir = 'candidates/preview';
    const scriptPath = await resolveSopReverseScriptPath(repoReal, env);
    let engine = 'studio-builtin-fallback';
    let scanResult = null;
    let validateResult = null;
    let files = {};

    if (scriptPath) {
      try {
        const mod = await import(pathToFileURL(scriptPath).href);
        if (typeof mod.scanSopInputs === 'function' && typeof mod.validateReverseCandidates === 'function') {
          scanResult = await mod.scanSopInputs({
            root: stageDir,
            inputs: [stagedRelInput],
            output: candidateRelDir,
            id: safeOrig,
            reqId: safeReq,
          });
          validateResult = await mod.validateReverseCandidates({
            root: stageDir,
            candidateDir: candidateRelDir,
          });
          engine = 'artifact-user-story/sop-reverse.mjs';
        }
      } catch {
        // Fallback to subprocess if dynamic import fails (e.g., module resolution boundary)
        const runProc = await resolveStreamingProcessRunner();
        const scanProc = await runProc({
          command: process.execPath,
          args: [
            scriptPath,
            'scan',
            '--root',
            stageDir,
            '--input',
            stagedRelInput,
            '--output',
            candidateRelDir,
            '--id',
            safeOrig,
            '--req-id',
            safeReq,
          ],
          cwd: stageDir,
          env: buildStudioChildEnv({ PATH: process.env.PATH || '', HOME: process.env.HOME || '' }),
          timeoutMs: 25000,
        });
        if (scanProc.exitCode === 0) {
          scanResult = JSON.parse(scanProc.stdoutText);
          const valProc = await runProc({
            command: process.execPath,
            args: [scriptPath, 'validate', '--root', stageDir, '--candidate-dir', candidateRelDir],
            cwd: stageDir,
            env: buildStudioChildEnv({ PATH: process.env.PATH || '', HOME: process.env.HOME || '' }),
            timeoutMs: 25000,
          });
          validateResult = JSON.parse(valProc.stdoutText || '{"ok":false}');
          engine = 'artifact-user-story/sop-reverse.mjs';
        }
      }
    }

    if (engine === 'artifact-user-story/sop-reverse.mjs') {
      const outDirAbs = join(stageDir, candidateRelDir);
      const names = ['reverse-scan.json', 'requirements.candidate.md', 'story-source.candidate.json', 'scenarios.candidate.md'];
      for (const name of names) {
        files[name] = await readFile(join(outDirAbs, name), 'utf8');
      }
    } else {
      files = buildFallbackSopCandidates({
        sourceText: inputContent,
        sourceLabel: inputDisplayPath,
        origId: safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`,
        reqId: safeReq,
        sourceDocuments,
      });
      validateResult = { ok: true, candidateDir: candidateRelDir, summary: { sourceCount: 1, scenarioCount: 1, errorCount: 0 }, errors: [] };
    }

    const rawParsedSummary = summarizeReverseArtifacts({
      reqMd: files['requirements.candidate.md'],
      storyJsonRaw: files['story-source.candidate.json'],
      scenMd: files['scenarios.candidate.md'],
      reverseScanRaw: files['reverse-scan.json'],
      validation: validateResult,
      sourceText: inputContent,
      sourceDocuments,
    });
    const basePreviewModel = buildBusinessPreviewModel({
      docSemantics,
      displayTitle: rawParsedSummary.title,
      fallbackRoles: extractBusinessRolesFromText(inputContent),
      rawStories: rawParsedSummary.userStories,
    });
    const rebuilt = applyPreviewEditsAndRebuildFiles({
      previewModel: basePreviewModel,
      candidateEdits,
      excludedKeys,
      safeOrig,
      safeReq,
      displayTitle: rawParsedSummary.title,
      sourceDocuments,
      baseFiles: files,
    });
    const cleanSecrets = Array.isArray(extraSecrets) ? extraSecrets.filter(Boolean) : [];
    const maskedFiles = cleanSecrets.length > 0
      ? maskWorkbenchValueDeep(rebuilt.files, cleanSecrets)
      : rebuilt.files;
    const rawDiagnosticFiles = cleanSecrets.length > 0
      ? maskWorkbenchValueDeep(files, cleanSecrets)
      : files;
    const writtenPaths = [];
    if (writeToRepo) {
      const defaultRelOut = `artifacts/user-stories/${safeOrig.startsWith('ORIG-') ? safeOrig : `ORIG-${safeOrig}`}`;
      const rawOut = normalizeRelPath(targetSubdir || defaultRelOut).replace(/\/+$/, '');
      const segs = rawOut.split('/').filter(Boolean);
      if (
        !rawOut
        || rawOut.startsWith('/')
        || rawOut.includes('\0')
        || segs.length < 2
        || segs[0] !== 'artifacts'
        || segs.includes('..')
        || segs.includes('.')
        || segs[1] === 'reviews'
        || segs.includes('reviews')
      ) {
        throw Object.assign(new Error(`仅允许写入受审仓库的 artifacts/ 安全子目录（收到：${rawOut || ''}）。`), { statusCode: 400 });
      }
      const cleanOut = segs.join('/');
      const writeTargetRoot = overlayReal || repoReal;
      for (const [fileName, content] of Object.entries(maskedFiles)) {
        const relFile = `${cleanOut}/${fileName}`;
        const absFile = await assertNoSymlinkAncestors(writeTargetRoot, relFile);
        try {
          const st = await lstat(absFile);
          if (st.isSymbolicLink() || !st.isFile()) {
            throw Object.assign(new Error(`目标路径为符号链接或非常规文件（${relFile}），已拒绝写入。`), { statusCode: 400 });
          }
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
        await writeFileAtomic(writeTargetRoot, relFile, content);
        writtenPaths.push(relFile);
      }
    }

    const parsedSummary = summarizeReverseArtifacts({
      reqMd: maskedFiles['requirements.candidate.md'],
      storyJsonRaw: maskedFiles['story-source.candidate.json'],
      scenMd: maskedFiles['scenarios.candidate.md'],
      reverseScanRaw: maskedFiles['reverse-scan.json'],
      validation: validateResult,
      sourceText: inputContent,
      sourceDocuments,
    });

    return maskWorkbenchValueDeep({
      ok: true,
      engine,
      inputPath: sanitizePublicText(inputDisplayPath),
      candidateId: safeOrig,
      reqId: safeReq,
      wroteToRepo: Boolean(writeToRepo),
      writtenToDraftOverlay: Boolean(writeToRepo && overlayReal),
      writtenPaths,
      appliedEditCount: rebuilt.appliedEditCount,
      excludedCount: rebuilt.excludedCount,
      previewModel: rebuilt.previewModel,
      rawDiagnostics: {
        requirementMarkdown: rawDiagnosticFiles['requirements.candidate.md'],
        scenariosMarkdown: rawDiagnosticFiles['scenarios.candidate.md'],
      },
      scanSummary: scanResult?.summary || parsedSummary.summary,
      files: maskedFiles,
      ...parsedSummary,
    }, cleanSecrets);
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}
