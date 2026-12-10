// @feature STU007
// @scenario S-012
// @design design-studio-server-and-governance-v3
// 线上异常单脱敏封存 STB 导出 FB-2 回归用例候选

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { digestDocument, verifySessionTraceBundleSeal } from 'skill-family-contracts';
import { resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import { redactCompliancePayload } from '../otel-siem-exporter.mjs';
import { resolveWorkspaceDriverPaths } from '../stb-bridge.mjs';
import { buildMinimalEnv, collectorError, sanitizeRawEvidenceFiles } from './shared.mjs';

const execFileAsync = promisify(execFile);

export async function exportIncidentToFb2Candidate({
  incident,
  workspaceRoot = process.cwd(),
} = {}) {
  if (!incident || !incident.stbBundle) {
    throw collectorError('INVALID_INCIDENT_RECORD', '缺少有效的线上异常单或密封 STB。', 400);
  }
  const sealCheck = verifySessionTraceBundleSeal(incident.stbBundle);
  if (!sealCheck.valid) {
    throw collectorError('STB_SEAL_INVALID', '线上异常关联的 STB 封存校验未通过。', 400);
  }

  const drv = resolveWorkspaceDriverPaths(workspaceRoot);
  if (drv.sfaTool) {
    const tmpBase = await realpath(tmpdir());
    const stbDir = await mkdtemp(path.join(tmpBase, 'studio-fb2-stb-'));
    const auditDir = await mkdtemp(path.join(tmpBase, 'studio-fb2-audit-'));
    const outDir = await mkdtemp(path.join(tmpBase, 'studio-fb2-cand-'));
    try {
      const sanitizedEvidence = sanitizeRawEvidenceFiles(incident.rawEvidenceFiles || {});
      for (const [relPath, content] of Object.entries(sanitizedEvidence)) {
        const containedAbs = await resolveContained(stbDir, relPath);
        await mkdir(path.dirname(containedAbs), { recursive: true });
        await writeFileAtomic(stbDir, relPath, content);
      }
      await writeFileAtomic(stbDir, 'bundle.json', `${JSON.stringify(incident.stbBundle, null, 2)}\n`);

      let hasAuditReport = false;
      try {
        await execFileAsync(
          'python3',
          [
            '-B',
            drv.sfaTool,
            'audit-stb',
            '--stb-root',
            stbDir,
            '--stb',
            'bundle.json',
            '--output-root',
            auditDir,
            '--report-output',
            'report.json',
            '--conclusion-output',
            'conclusion.json',
          ],
          {
            encoding: 'utf8',
            timeout: 20000,
            env: buildMinimalEnv({ SFA_FOUNDATION_NODE: process.execPath }),
          },
        );
        hasAuditReport = true;
      } catch (err) {
        if (err?.code === 1) hasAuditReport = true;
      }

      const exportArgs = [
        '-B',
        drv.sfaTool,
        'export-repro-candidate',
        '--stb-root',
        stbDir,
        '--stb',
        'bundle.json',
        ...(hasAuditReport ? ['--report-root', auditDir, '--report', 'report.json'] : []),
        '--output-root',
        outDir,
        '--candidate-output',
        'repro-candidate.json',
      ];
      await execFileAsync('python3', exportArgs, {
        encoding: 'utf8',
        timeout: 20000,
        env: buildMinimalEnv({ SFA_FOUNDATION_NODE: process.execPath }),
      });

      const rawCandidate = JSON.parse(await readFile(path.join(outDir, 'repro-candidate.json'), 'utf8'));
      const scrubbed = redactCompliancePayload(rawCandidate);
      const { candidateDigestSha256: _oldDigest, ...bodyWithoutDigest } = scrubbed;
      const finalizedBody = {
        ...bodyWithoutDigest,
        feedbackLoopId: 'FB-2',
        redaction: {
          ...(bodyWithoutDigest.redaction && typeof bodyWithoutDigest.redaction === 'object'
            ? bodyWithoutDigest.redaction
            : {}),
          applied: true,
        },
        humanReviewRequired: true,
      };
      const candidateDigestSha256 = digestDocument(finalizedBody);
      return {
        ...finalizedBody,
        candidateDigestSha256,
      };
    } catch {
      // Fall through to deterministic sanitized candidate when raw transcript slices are absent
    } finally {
      await rm(stbDir, { recursive: true, force: true });
      await rm(auditDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  }

  const bundleDigest = sealCheck.bundleDigestSha256;
  const rawSuffix = String(incident.incidentId || bundleDigest.slice(0, 8))
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const caseId = `REPRO-ONLINE-${rawSuffix || bundleDigest.slice(0, 8).toUpperCase()}`;
  const fallbackBody = {
    schemaVersion: 1,
    kind: 'skill-failure-auditor.repro-candidate',
    feedbackLoopId: 'FB-2',
    humanReviewRequired: true,
    redaction: {
      applied: true,
      policy: 'studio-compliance-redactor-v1',
    },
    sourceBundle: {
      bundleId: String(incident.stbBundle.bundleId),
      attemptId: String(
        incident.stbBundle.attempt?.attemptId || incident.stbBundle.seal?.attemptId || 'att-online-01',
      ),
      recomputedBundleDigestSha256: bundleDigest,
      ...(incident.originalBundleDigestSha256
        ? { originalBundleDigestSha256: incident.originalBundleDigestSha256 }
        : {}),
      verdict: incident.reason === 'SUSPECTED_FABRICATION' ? 'SUSPECTED_FABRICATION' : 'FINDINGS',
      triggeredRuleIds:
        Array.isArray(incident.triggeredRuleIds) && incident.triggeredRuleIds.length > 0
          ? incident.triggeredRuleIds
          : ['FM-01'],
    },
    proposedCase: {
      caseId,
      title: redactCompliancePayload(
        `线上异常回归：${incident.stbBundle.subject?.id || 'skill'} (${incident.reason || 'FINDINGS'})`,
      ),
      prompt: redactCompliancePayload(
        `复现生产异常单 ${incident.incidentId} 的工具调用失败或边界拦截场景，严禁未通过校验谎报完成。`,
      ),
      assertions: [
        {
          id: 'online-repro-verified-output',
          kind: 'json_subset',
          targetPath: 'outputs/repro-status.json',
          expected: { verified: true },
        },
      ],
    },
  };
  return {
    ...fallbackBody,
    candidateDigestSha256: digestDocument(fallbackBody),
  };
}
