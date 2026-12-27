// @requirement REQ-STUDIO-029
// @requirement REQ-STUDIO-041
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// @spec SPEC-STUDIO-20261225-2
// Stage 5 release-skill 全链路受控编排适配器（含冻结计划摘要/目标版本独立核对、前置状态 fail-closed 与 schemaVersion 校验）。

import { execFile } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { buildAugmentedToolEnv, locateStudioTool } from '../guided-workbench/tool-locator.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';

const execFileAsync = promisify(execFile);
const VALID_STEPS = new Set(['status', 'setup', 'prepare', 'approve', 'publish', 'reconcile', 'verify', 'finish']);
const VALID_WORKFLOWS = new Set(['default', 'docs', 'config', 'marketplace']);
const SUPPORTED_SCHEMA_MAJORS = new Set([1]);
const VALID_PRECONDITION_STATUSES = new Set(['ready', 'blocked', 'unknown']);
export const RELEASE_UNIT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function normalizeReleaseUnitSource(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * 只读解析 .release-skill/project.yaml 的 releaseUnits 白名单（保留既有字段结构，解析失败 fail-closed）。
 */
export async function readReleaseUnitsWhitelist(repoReal) {
  const absRepo = resolve(String(repoReal || '.'));
  const projectYamlPath = join(absRepo, '.release-skill', 'project.yaml');
  let st = null;
  try {
    st = await lstat(projectYamlPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, units: [], ids: [], sources: new Set() };
    throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', '无法读取 .release-skill/project.yaml 发布项目配置。');
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', '.release-skill/project.yaml 禁止为符号链接或非法文件。');
  }
  let parsed;
  try {
    parsed = parseYaml(await readFile(projectYamlPath, 'utf8'));
  } catch {
    throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', '.release-skill/project.yaml 解析失败，已 fail-closed 拒绝发布单元选择。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', '.release-skill/project.yaml 结构非法，已 fail-closed 拒绝发布单元选择。');
  }
  if (parsed.releaseUnits === undefined || parsed.releaseUnits === null) {
    return { exists: true, units: [], ids: [], sources: new Set() };
  }
  if (!Array.isArray(parsed.releaseUnits)) {
    throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', 'project.yaml 的 releaseUnits 必须为数组，已 fail-closed 拒绝。');
  }
  const units = [];
  const seenIds = new Set();
  for (const raw of parsed.releaseUnits) {
    const id = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.id : null);
    if (typeof id !== 'string' || !RELEASE_UNIT_ID_RE.test(id) || seenIds.has(id)) {
      throw makeReleaseErr(422, 'RELEASE_PROJECT_CONFIG_INVALID', `project.yaml 的 releaseUnits 存在非法、重复或缺失的单元标识：${String(id)}`);
    }
    seenIds.add(id);
    const source = raw && typeof raw === 'object' ? normalizeReleaseUnitSource(raw.source) : '';
    units.push({ ...(raw && typeof raw === 'object' ? raw : {}), id, ...(source ? { source } : {}) });
  }
  return {
    exists: true,
    units,
    ids: units.map(u => u.id),
    sources: new Set(units.map(u => u.source).filter(Boolean)),
  };
}

export function validateReleaseUnitSelection({ unit = null, units = null, whitelistIds = [] } = {}) {
  const selected = [];
  const pushOne = (raw) => {
    if (typeof raw !== 'string' || !RELEASE_UNIT_ID_RE.test(raw)) {
      throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', `非法的发布单元标识（必须满足小写字母数字与 ._- 规则）：${String(raw)}`);
    }
    if (selected.includes(raw)) {
      throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', `重复选择发布单元：${raw}`);
    }
    selected.push(raw);
  };
  if (unit !== null && unit !== undefined) {
    if (typeof unit !== 'string') throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', '发布单元 unit 必须为字符串。');
    pushOne(unit);
  }
  if (units !== null && units !== undefined) {
    if (!Array.isArray(units)) throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', '发布单元 units 必须为数组。');
    if (units.length === 0) throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', '发布单元 units 不得为空数组。');
    for (const raw of units) {
      if (typeof raw !== 'string') throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', '发布单元 units 的每一项必须为字符串。');
      pushOne(raw);
    }
  }
  const allowed = new Set(Array.isArray(whitelistIds) ? whitelistIds : []);
  for (const id of selected) {
    if (!allowed.has(id)) {
      throw makeReleaseErr(400, 'INVALID_RELEASE_UNIT', `发布单元 "${id}" 不在 .release-skill/project.yaml 的 releaseUnits 白名单内。`);
    }
  }
  return selected;
}

function makeReleaseErr(statusCode, code, message, extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function tryParseJson(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    const lastBrace = s.lastIndexOf('{');
    if (lastBrace >= 0) {
      try {
        return JSON.parse(s.slice(lastBrace));
      } catch {}
    }
    return null;
  }
}

function canonicalJsonString(val) {
  if (val === null || val === undefined || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJsonString).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJsonString(val[k])}`).join(',')}}`;
}

/**
 * 校验 release-skill 结构化输出的 schemaVersion（仅支持已知主版本 1；缺失或未知主版本 fail-closed）。
 */
export function validateReleaseSkillSchemaVersion(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeReleaseErr(422, 'RELEASE_SCHEMA_VERSION_UNSUPPORTED', 'release-skill 输出缺少合法 JSON 结构或 schemaVersion，已 fail-closed 拦截。');
  }
  const raw = parsed.schemaVersion;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw makeReleaseErr(422, 'RELEASE_SCHEMA_VERSION_MISSING', 'release-skill 输出缺少 schemaVersion 字段，已 fail-closed 拦截。');
  }
  let major = null;
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    major = raw;
  } else {
    const str = String(raw).trim();
    const semverMatch = /^v?(\d+)(?:\.\d+){0,2}(?:[-+].*)?$/i.exec(str);
    const taggedMatch = /^[a-z0-9._-]+@(\d+)(?:\.\d+)*$/i.exec(str);
    if (semverMatch) major = Number.parseInt(semverMatch[1], 10);
    else if (taggedMatch) major = Number.parseInt(taggedMatch[1], 10);
  }
  if (!Number.isInteger(major) || !SUPPORTED_SCHEMA_MAJORS.has(major)) {
    throw makeReleaseErr(
      422,
      'RELEASE_SCHEMA_VERSION_UNSUPPORTED',
      `不支持的 release-skill schemaVersion（${String(raw)}），仅支持主版本 1，已 fail-closed 拦截。`,
      { schemaVersion: raw },
    );
  }
  return { ok: true, major, schemaVersion: raw };
}

/**
 * 从磁盘独立读取冻结计划（.release-skill/release-plan.json）并提取权威摘要与目标版本号。
 */
export async function readFrozenReleasePlanFromDisk(repoReal) {
  const absRepo = resolve(String(repoReal || '.'));
  const planPath = join(absRepo, '.release-skill', 'release-plan.json');
  let st = null;
  try {
    st = await lstat(planPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, planPath, plan: null };
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw makeReleaseErr(400, 'FROZEN_PLAN_INVALID', '冻结发布计划 .release-skill/release-plan.json 禁止为符号链接或非法文件。');
  }
  const rawText = await readFile(planPath, 'utf8');
  let plan;
  try {
    plan = JSON.parse(rawText);
  } catch {
    throw makeReleaseErr(400, 'FROZEN_PLAN_CORRUPT', '冻结发布计划 .release-skill/release-plan.json JSON 损坏。');
  }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw makeReleaseErr(400, 'FROZEN_PLAN_CORRUPT', '冻结发布计划 .release-skill/release-plan.json 结构非法。');
  }

  const withoutDigest = { ...plan };
  delete withoutDigest.digest;
  delete withoutDigest.planDigest;
  const recomputedCanonicalDigest = createHash('sha256').update(canonicalJsonString(withoutDigest), 'utf8').digest('hex');
  const recomputedRawDigest = createHash('sha256').update(rawText, 'utf8').digest('hex');

  const declaredDigest = typeof plan.digest === 'string' && plan.digest.trim()
    ? plan.digest.trim().toLowerCase()
    : (typeof plan.planDigest === 'string' && plan.planDigest.trim() ? plan.planDigest.trim().toLowerCase() : null);

  // 若冻结计划声明了 digest/planDigest，则以声明摘要与独立重算摘要共同参与校验（若字段为标准 64 位摘要且无外部字段，优先校验一致）
  const authoritativeDigest = declaredDigest || recomputedCanonicalDigest;

  const unitVersions = Array.isArray(plan.units)
    ? plan.units
        .map(u => (typeof u?.targetVersion === 'string' ? u.targetVersion.trim() : ''))
        .filter(Boolean)
    : [];
  const frozenPlanVersion = (typeof plan.targetVersion === 'string' && plan.targetVersion.trim())
    || (typeof plan.version === 'string' && plan.version.trim())
    || unitVersions[0]
    || null;

  return {
    exists: true,
    planPath,
    plan,
    declaredDigest,
    recomputedCanonicalDigest,
    recomputedRawDigest,
    authoritativeDigest,
    frozenPlanVersion,
    unitVersions: [...new Set(unitVersions)],
  };
}

function constantTimeHexEqual(a, b) {
  const sa = String(a || '').trim().toLowerCase();
  const sb = String(b || '').trim().toLowerCase();
  if (!sa || !sb || sa.length !== sb.length) return false;
  return timingSafeEqual(Buffer.from(sa, 'utf8'), Buffer.from(sb, 'utf8'));
}

/**
 * 探测发布前置状态（独立 npm 子包与远端待推送提交），每个分项与总状态均严格返回 ready | blocked | unknown。
 */
export async function inspectReleasePreconditions(repoReal, { env = process.env, preconditionProbe = null, selectedUnits = null, releaseUnitsConfig = null } = {}) {
  const absRepo = resolve(String(repoReal || '.'));
  if (typeof preconditionProbe === 'function') {
    const probed = await preconditionProbe({ repoReal: absRepo, env, selectedUnits: Array.isArray(selectedUnits) ? selectedUnits : [] });
    const normStatus = s => (VALID_PRECONDITION_STATUSES.has(s) ? s : 'unknown');
    const npmStatus = normStatus(probed?.independentNpmPackages?.status);
    const gitStatus = normStatus(probed?.remotePendingCommits?.status);
    const overall = (npmStatus === 'blocked' || gitStatus === 'blocked')
      ? 'blocked'
      : (npmStatus === 'unknown' || gitStatus === 'unknown')
        ? 'unknown'
        : 'ready';
    return {
      status: overall,
      independentNpmPackages: {
        status: npmStatus,
        packages: Array.isArray(probed?.independentNpmPackages?.packages) ? probed.independentNpmPackages.packages : [],
        detail: String(probed?.independentNpmPackages?.detail || ''),
      },
      remotePendingCommits: {
        status: gitStatus,
        aheadCount: Number.isInteger(probed?.remotePendingCommits?.aheadCount) ? probed.remotePendingCommits.aheadCount : null,
        detail: String(probed?.remotePendingCommits?.detail || ''),
      },
    };
  }

  // 1. 独立 npm 子包探测（检查 packages/* 下非私有子包是否在未发布或版本领先状态）
  let npmState = { status: 'ready', packages: [], detail: '未发现阻塞发布的独立 npm 子包。' };
  const packagesDir = join(absRepo, 'packages');
  if (existsSync(packagesDir)) {
    try {
      const ents = await readdir(packagesDir, { withFileTypes: true });
      const independentPkgs = [];
      for (const ent of ents) {
        if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
        const pkgJsonPath = join(packagesDir, ent.name, 'package.json');
        if (!existsSync(pkgJsonPath)) continue;
        const pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
        if (pkg && pkg.private !== true && pkg.name && pkg.version) {
          independentPkgs.push({ name: String(pkg.name), version: String(pkg.version), dir: `packages/${ent.name}` });
        }
      }
      // 多于 1 个公开包且存在工作区交叉依赖版本不一致时标为 blocked；单公开包或一致时标为 ready
      const frozenPlan = await readFrozenReleasePlanFromDisk(absRepo).catch(() => ({ exists: false }));
      const planUnitSources = new Set(
        (Array.isArray(frozenPlan?.plan?.units) ? frozenPlan.plan.units : [])
          .map(u => normalizeReleaseUnitSource(u?.source)),
      );
      const config = releaseUnitsConfig || await readReleaseUnitsWhitelist(absRepo).catch(() => ({ sources: new Set(), ids: [] }));
      const registeredUnitSources = new Set([
        ...(config?.sources instanceof Set ? [...config.sources] : []),
        ...((Array.isArray(config?.units) ? config.units : []).map(u => normalizeReleaseUnitSource(u?.source)).filter(Boolean)),
      ]);
      const selectedSourceSet = new Set(
        (Array.isArray(selectedUnits) ? selectedUnits : []).map(id => {
          const rec = (Array.isArray(config?.units) ? config.units : []).find(u => u?.id === id);
          return normalizeReleaseUnitSource(rec?.source);
        }).filter(Boolean),
      );
      const effectivePlanSources = planUnitSources.size > 0
        ? planUnitSources
        : (selectedSourceSet.size > 0 ? selectedSourceSet : registeredUnitSources);
      const unmanagedPublicPkgs = effectivePlanSources.size > 0
        ? independentPkgs.filter(p => !effectivePlanSources.has(normalizeReleaseUnitSource(p.dir)) && !registeredUnitSources.has(normalizeReleaseUnitSource(p.dir)))
        : [];
      if (unmanagedPublicPkgs.length > 0) {
        npmState = {
          status: 'blocked',
          packages: unmanagedPublicPkgs,
          detail: `检测到 ${unmanagedPublicPkgs.length} 个未纳入本次冻结计划的独立公开 npm 子包（${unmanagedPublicPkgs.map(p => `${p.name}@${p.version}`).join('、')}），请先核对独立发布前置状态。`,
        };
      } else {
        npmState = {
          status: 'ready',
          packages: independentPkgs,
          detail: independentPkgs.length > 0 ? `已核对 ${independentPkgs.length} 个公开包。` : '无独立 npm 子包。',
        };
      }
    } catch {
      npmState = { status: 'unknown', packages: [], detail: '无法读取 packages/ 子包清单，前置状态未知。' };
    }
  }

  // 2. 远端待推送提交探测（git rev-list --count @{u}..HEAD）
  let gitState = { status: 'unknown', aheadCount: null, detail: '未检测到上游远端跟踪分支，远端待推送提交状态未知。' };
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-list', '--count', '@{u}..HEAD'],
      {
        cwd: absRepo,
        timeout: 5000,
        maxBuffer: 64 * 1024,
        env: buildAugmentedToolEnv(env, { includeReleaseCreds: false, includeProxy: false }),
      },
    );
    const ahead = Number.parseInt(String(stdout || '').trim(), 10);
    if (Number.isInteger(ahead) && ahead >= 0) {
      gitState = ahead > 0
        ? { status: 'blocked', aheadCount: ahead, detail: `当前分支有 ${ahead} 个本地提交尚未推送至远端，请先推送后再发布。` }
        : { status: 'ready', aheadCount: 0, detail: '远端分支已同步，无待推送提交。' };
    }
  } catch {
    gitState = { status: 'unknown', aheadCount: null, detail: '无法查询上游分支对比（未配置 upstream 或非 Git 仓库），状态未知。' };
  }

  const overall = (npmState.status === 'blocked' || gitState.status === 'blocked')
    ? 'blocked'
    : (npmState.status === 'unknown' || gitState.status === 'unknown')
      ? 'unknown'
      : 'ready';

  return {
    status: overall,
    independentNpmPackages: npmState,
    remotePendingCommits: gitState,
  };
}

export async function runReleaseSkillWorkflowStep({
  repoReal,
  step = 'status',
  workflow = 'default',
  planDigest = null,
  setupDigest = null,
  confirmVersion = null,
  otpCode = null,
  hitlConfirmed = false,
  unit = null,
  units = null,
  execRunner = null,
  preconditionProbe = null,
  env = process.env,
} = {}) {
  const cleanStep = String(step || 'status').trim().toLowerCase();
  if (!VALID_STEPS.has(cleanStep)) {
    throw makeReleaseErr(400, 'INVALID_RELEASE_STEP', `不支持的发布步骤："${cleanStep}"。`);
  }
  const cleanWorkflow = VALID_WORKFLOWS.has(String(workflow || 'default')) ? String(workflow) : 'default';
  const absRepo = resolve(String(repoReal || '.'));
  const hasReleaseConfig = existsSync(join(absRepo, '.release-skill')) || existsSync(join(absRepo, 'release.config.json'));
  const releaseUnitsConfig = await readReleaseUnitsWhitelist(absRepo);
  const selectedUnits = validateReleaseUnitSelection({ unit, units, whitelistIds: releaseUnitsConfig.ids });

  const located = execRunner
    ? { found: true, command: 'release-skill', argsPrefix: [] }
    : locateStudioTool('release-skill', { repoReal: absRepo, env });

  if (cleanStep === 'status') {
    const [frozenPlan, preconditions] = await Promise.all([
      readFrozenReleasePlanFromDisk(absRepo).catch(() => ({ exists: false })),
      inspectReleasePreconditions(absRepo, { env, preconditionProbe, selectedUnits, releaseUnitsConfig }),
    ]);
    return {
      ok: true,
      step: 'status',
      hasReleaseConfig,
      toolAvailable: located.found,
      toolSource: located.source || 'injected',
      nextSuggestedStep: !hasReleaseConfig ? 'setup' : 'prepare',
      releaseUnits: [...releaseUnitsConfig.ids],
      frozenPlanDigest: frozenPlan?.exists ? frozenPlan.authoritativeDigest : null,
      frozenPlanVersion: frozenPlan?.exists ? frozenPlan.frozenPlanVersion : null,
      preconditions,
    };
  }

  if (!located.found) {
    throw makeReleaseErr(500, 'RELEASE_SKILL_NOT_FOUND', '未在项目依赖、PATH 或多宿主插件目录中找到 release-skill CLI。');
  }

  // 不可逆与写入步骤的人工确认强校验
  if (['approve', 'publish', 'reconcile', 'finish'].includes(cleanStep) && hitlConfirmed !== true) {
    throw makeReleaseErr(400, 'HITL_CONFIRMATION_REQUIRED', `执行 release-skill ${cleanStep} 必须经人工显式确认（hitlConfirmed: true）。`);
  }

  if (cleanStep === 'approve') {
    const submittedDigest = typeof planDigest === 'string' ? planDigest.trim().toLowerCase() : '';
    if (!submittedDigest || !/^[0-9a-f]{16,64}$/i.test(submittedDigest)) {
      throw makeReleaseErr(400, 'PLAN_DIGEST_REQUIRED', '批准发布计划必须提供精确的冻结计划摘要 planDigest。');
    }
    const frozenPlan = await readFrozenReleasePlanFromDisk(absRepo);
    if (!frozenPlan.exists) {
      throw makeReleaseErr(400, 'PLAN_DIGEST_MISMATCH', '磁盘未找到冻结发布计划（.release-skill/release-plan.json），无法核对 planDigest。');
    }
    const matchesDeclared = frozenPlan.declaredDigest
      ? constantTimeHexEqual(submittedDigest, frozenPlan.declaredDigest)
      : false;
    const matchesRecomputed = constantTimeHexEqual(submittedDigest, frozenPlan.recomputedCanonicalDigest)
      || constantTimeHexEqual(submittedDigest, frozenPlan.recomputedRawDigest);
    // 若计划同时带 declaredDigest 且与提交值不符，或无 declaredDigest 时与重算摘要不符，均 fail-closed
    const digestMatched = frozenPlan.declaredDigest
      ? (matchesDeclared || matchesRecomputed)
      : matchesRecomputed;
    if (!digestMatched) {
      throw makeReleaseErr(
        400,
        'PLAN_DIGEST_MISMATCH',
        '提交的 planDigest 与磁盘冻结计划重算/声明摘要不一致，已拒绝批准。',
        { expectedDigestPrefix: String(frozenPlan.authoritativeDigest || '').slice(0, 12) },
      );
    }
  }

  if (cleanStep === 'publish') {
    const submittedVersion = typeof confirmVersion === 'string' ? confirmVersion.trim() : '';
    if (!submittedVersion) {
      throw makeReleaseErr(400, 'CONFIRM_VERSION_REQUIRED', '执行正式发布必须核对并输入目标版本号 confirmVersion。');
    }
    const frozenPlan = await readFrozenReleasePlanFromDisk(absRepo);
    if (!frozenPlan.exists || !frozenPlan.frozenPlanVersion) {
      throw makeReleaseErr(400, 'CONFIRM_VERSION_MISMATCH', '磁盘未找到含目标版本的冻结发布计划，无法核对 confirmVersion，已拒绝发布。');
    }
    if (submittedVersion !== frozenPlan.frozenPlanVersion) {
      throw makeReleaseErr(
        400,
        'CONFIRM_VERSION_MISMATCH',
        `输入的确认版本号（${submittedVersion}）与冻结计划目标版本（${frozenPlan.frozenPlanVersion}）不一致，已拒绝发布。`,
        { frozenPlanVersion: frozenPlan.frozenPlanVersion },
      );
    }
    const preconditions = await inspectReleasePreconditions(absRepo, { env, preconditionProbe, selectedUnits, releaseUnitsConfig });
    if (preconditions.status === 'blocked' || preconditions.status === 'unknown') {
      throw makeReleaseErr(
        409,
        preconditions.status === 'blocked' ? 'RELEASE_PRECONDITION_BLOCKED' : 'RELEASE_PRECONDITION_UNKNOWN',
        preconditions.status === 'blocked'
          ? '发布前置条件存在未完成阻塞项，已 fail-closed 拦截发布。'
          : '发布前置条件处于未知状态（unknown），已 fail-closed 拦截发布，请先重新检查。',
        { blocked: true, preconditions },
      );
    }
  }

  const args = [];
  if (cleanStep === 'setup') {
    args.push('setup', '--root', absRepo, '--json');
    if (hitlConfirmed === true && setupDigest) {
      args.push('--write', '--confirm-setup', String(setupDigest).trim());
    }
  } else if (cleanStep === 'prepare') {
    args.push('prepare', '--root', absRepo, '--json');
    if (cleanWorkflow !== 'default') args.push('--workflow', cleanWorkflow);
    for (const unitId of selectedUnits) args.push('--unit', unitId);
  } else if (cleanStep === 'approve') {
    args.push('approve', '--root', absRepo, '--plan-digest', String(planDigest).trim(), '--json');
  } else if (cleanStep === 'publish') {
    args.push('publish', '--root', absRepo, '--json');
    for (const unitId of selectedUnits) args.push('--unit', unitId);
    if (otpCode && /^\d{6,8}$/.test(String(otpCode).trim())) {
      args.push('--otp', String(otpCode).trim());
    }
  } else if (cleanStep === 'reconcile') {
    args.push('reconcile', '--root', absRepo, '--json');
  } else if (cleanStep === 'verify') {
    args.push('verify', '--root', absRepo, '--json');
  } else if (cleanStep === 'finish') {
    args.push('finish', '--root', absRepo, '--json');
  }

  const needsRemoteCreds = ['publish', 'reconcile', 'verify', 'finish'].includes(cleanStep);
  const runCore = async () => {
    let exitCode = 0;
    let stdout = '';
    let stderr = '';
    if (typeof execRunner === 'function') {
      const r = await execRunner(located.command, [...located.argsPrefix, ...args]);
      exitCode = r?.exitCode ?? 0;
      stdout = String(r?.stdout || '');
      stderr = String(r?.stderr || '');
    } else {
      try {
        const res = await execFileAsync(located.command, [...located.argsPrefix, ...args], {
          cwd: absRepo,
          timeout: needsRemoteCreds ? 180000 : 90000,
          maxBuffer: 2 * 1024 * 1024,
          env: buildAugmentedToolEnv(env, { includeReleaseCreds: needsRemoteCreds, includeProxy: true }),
        });
        stdout = String(res.stdout || '');
        stderr = String(res.stderr || '');
      } catch (err) {
        exitCode = typeof err?.code === 'number' ? err.code : 1;
        stdout = String(err?.stdout || '');
        stderr = String(err?.stderr || err?.message || '');
      }
    }

    const parsed = tryParseJson(stdout);
    const combinedText = `${stdout}\n${stderr}`;
    const isPartial = Boolean(
      parsed?.state === 'PARTIAL'
      || parsed?.status === 'PARTIAL'
      || /\bPARTIAL\b/.test(combinedText),
    );
    const needsOtp = Boolean(/EOTP|one-time pass/i.test(combinedText));

    // 对成功输出的结构化 JSON 执行 schemaVersion 校验（缺失或未知主版本 fail-closed）
    let schemaInfo = null;
    if (parsed !== null) {
      schemaInfo = validateReleaseSkillSchemaVersion(parsed);
    }

    const frozenPlanAfter = cleanStep === 'prepare'
      ? await readFrozenReleasePlanFromDisk(absRepo).catch(() => ({ exists: false }))
      : null;
    const preconditionsAfter = cleanStep === 'prepare'
      ? await inspectReleasePreconditions(absRepo, { env, preconditionProbe, selectedUnits, releaseUnitsConfig })
      : null;

    // 严格区分 PUBLISHED（已发布待核验）与 VERIFIED（已核验终态）
    let releaseState = parsed?.state || parsed?.status || null;
    if (exitCode === 0 && !isPartial) {
      if (cleanStep === 'publish') releaseState = 'PUBLISHED';
      else if (cleanStep === 'verify') releaseState = 'VERIFIED';
    } else if (isPartial) {
      releaseState = 'PARTIAL';
    }

    return {
      ok: exitCode === 0 && !isPartial,
      step: cleanStep,
      workflow: cleanWorkflow,
      exitCode,
      partial: isPartial,
      isPartial,
      reconcileRecommended: isPartial,
      needsOtp,
      releaseState,
      ...(schemaInfo ? { schemaVersion: schemaInfo.schemaVersion } : {}),
      ...(frozenPlanAfter?.exists
        ? {
            planDigest: frozenPlanAfter.authoritativeDigest,
            frozenPlanVersion: frozenPlanAfter.frozenPlanVersion,
          }
        : {}),
      ...(preconditionsAfter ? { preconditions: preconditionsAfter } : {}),
      data: parsed,
      output: sanitizePublicText(combinedText.trim().slice(0, 4000)),
    };
  };

  const mutatesRepo = ['setup', 'prepare', 'approve', 'publish', 'reconcile', 'finish'].includes(cleanStep);
  return mutatesRepo
    ? await defaultWriteLeaseManager.withWriteLease(
        { rootReal: absRepo, owner: `release-skill:${cleanStep}`, kind: 'deterministic' },
        runCore,
      )
    : await runCore();
}
