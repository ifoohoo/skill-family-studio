// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 三层标识、智能重名消歧与因果变更摘要共享纯函数模块（前后端同构，零 Node 内置依赖）。
 * 严禁使用中文间隔号 U+00B7，严禁硬编码个人模型偏好字面量。
 */

const STATUS_LABELS_ZH = Object.freeze({
  active: '已启用',
  approved: '已批准',
  verified: '已核验',
  verified_satisfied: '已验证满足',
  traceability_locked: '追溯双锁齐备',
  accepted: '已采纳',
  draft: '草稿',
  open: '进行中',
  in_progress: '推进中',
  running: '运行中',
  reviewing: '审阅中',
  todo: '待推进',
  planned: '待推进',
  pending: '待推进',
  pending_review: '待审阅',
  needs_sync: '待同步更新',
  changes_requested: '需修改',
  done: '已完成',
  completed: '已完成',
  passed: '已完成',
  built: '已构建',
  failed: '未通过',
  error: '执行异常',
  blocked: '前置受阻',
  skipped: '已跳过',
  explicitly_skipped: '已跳过',
  not_evaluated: '未执行评估',
  deprecated: '已停用',
  retired: '已停用',
  abandoned: '已停用',
  deferred: '暂缓',
  merged: '已合并',
  retained: '保留',
  allocated: '已拆派',
  valid: '记录完整',
  fresh: '记录完整',
  none: '暂无记录',
  empty: '暂无记录',
  chain_broken: '记录链异常',
  broken: '记录链异常',
  stale_head: '待刷新同步',
  stale: '待刷新同步',
  drifted: '待刷新同步',
  exited: '已结束',
  timed_out: '已超时',
  paused: '已暂停',
  artifact_changed: '文档内容已更新',
  source_changed: '实现代码已更新',
});

const WELL_KNOWN_FILE_TITLES = Object.freeze({
  'agents.md': { title: '智能体协作规范', kindLabel: '规范文档' },
  'claude.md': { title: '宿主协作指引', kindLabel: '规范文档' },
  'readme.md': { title: '项目说明文档', kindLabel: '说明文档' },
  'user-guide.md': { title: '用户操作手册', kindLabel: '说明文档' },
  'changelog.md': { title: '版本演进记录', kindLabel: '说明文档' },
  'source-of-truth.md': { title: '工程单一事实源说明', kindLabel: '规范文档' },
  license: { title: '开源许可证', kindLabel: '规范文档' },
  notice: { title: '版权与归属声明', kindLabel: '规范文档' },
  'package.json': { title: '项目包与脚本配置', kindLabel: '工程配置' },
  'artifact-graph.config.yaml': { title: '制品追溯图谱配置', kindLabel: '工程配置' },
  'artifact-graph.config.yml': { title: '制品追溯图谱配置', kindLabel: '工程配置' },
  'plugin.json': { title: '插件清单配置', kindLabel: '工程配置' },
  'agent-methods.yaml': { title: '中文表达方法配置', kindLabel: '工程配置' },
  'agent-methods.yml': { title: '中文表达方法配置', kindLabel: '工程配置' },
  'public-release.json': { title: '公开发布边界配置', kindLabel: '工程配置' },
  'profile.json': { title: '项目画像配置', kindLabel: '工程配置' },
  'project.yaml': { title: '项目画像配置', kindLabel: '工程配置' },
  'mkdocs.yml': { title: '文档站导航配置', kindLabel: '工程配置' },
  'site-coverage-lock.json': { title: '文档站覆盖率锁', kindLabel: '工程配置' },
  'traceability-version-lock.json': { title: '制品与代码版本锁', kindLabel: '工程配置' },
  'portfolio-allocations.json': { title: '跨项目需求拆派清单', kindLabel: '规划台账' },
  'upstream-bindings.json': { title: '上游规划绑定清单', kindLabel: '规划台账' },
  'sft-test-plan.json': { title: '测试验收方案', kindLabel: '验证方案' },
  'sft-runs.json': { title: '自动化实测收据', kindLabel: '实测收据' },
  'latest-test-evidence.json': { title: '最新测试执行证据', kindLabel: '实测收据' },
  'lifecycle-ecosystem.registry.json': { title: '全生态横展注册表', kindLabel: '工程配置' },
});

const LEADING_MACHINE_ID_RE = /^(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+)\s*(?:[:：\-—|]\s*|\s+(?=[\u4e00-\u9fff]))/i;

const BARE_MACHINE_ID_RE = /^(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+|case-[a-z0-9_-]+|rel-[a-z0-9_-]+)$/i;

export function formatHumanStatus(rawStatus) {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return '';
  const exact = STATUS_LABELS_ZH[raw] || STATUS_LABELS_ZH[raw.toLowerCase()];
  if (exact) return exact;
  return raw.replace(/\u00b7/g, ' | ');
}

const TRAILING_PAREN_MACHINE_ID_RE = /\s*[（(]\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN)-[A-Za-z0-9_.-]+[^）)]*[）)]\s*$/i;

export function stripLeadingMachineIdPrefix(rawTitle = '') {
  let text = String(rawTitle ?? '').replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  for (let i = 0; i < 2; i++) {
    const next = text.replace(LEADING_MACHINE_ID_RE, '').trim();
    if (!next || next === text) break;
    text = next;
  }
  for (let i = 0; i < 2; i++) {
    const strippedTail = text.replace(TRAILING_PAREN_MACHINE_ID_RE, '').trim();
    if (!strippedTail || strippedTail === text) break;
    text = strippedTail;
  }
  return text;
}

function splitPathParts(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const segs = norm.split('/').filter(Boolean);
  const baseName = segs[segs.length - 1] || '';
  const dirPath = segs.length > 1 ? segs.slice(0, -1).join('/') : '';
  const dotIdx = baseName.lastIndexOf('.');
  const ext = dotIdx > 0 ? baseName.slice(dotIdx).toLowerCase() : '';
  const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  return { norm, segs, baseName, dirPath, ext, stem };
}

export function inferFileKindAndModuleArea(relPath = '') {
  const { norm, baseName, ext } = splitPathParts(relPath);
  const lower = norm.toLowerCase();
  const lowerBase = baseName.toLowerCase();

  if (lowerBase.startsWith('pnpm-') && (lowerBase.endsWith('.yaml') || lowerBase.endsWith('.yml'))) {
    return {
      kindLabel: '工程配置',
      moduleArea: '工程与发布配置',
      isCodeFile: false,
    };
  }

  if (WELL_KNOWN_FILE_TITLES[lowerBase]) {
    return {
      kindLabel: WELL_KNOWN_FILE_TITLES[lowerBase].kindLabel,
      moduleArea: WELL_KNOWN_FILE_TITLES[lowerBase].kindLabel === '工程配置' ? '工程与发布配置' : '说明与规范文档',
      isCodeFile: false,
    };
  }
  if (lowerBase === 'skill.md' || lower.includes('/skills/') || lower.startsWith('skills/')) {
    return { kindLabel: '技能指令', moduleArea: '技能指令与规则', isCodeFile: false };
  }
  if (lower.includes('artifacts/requirements/') || /^req-/i.test(baseName)) {
    return { kindLabel: '需求条目', moduleArea: '业务需求台账', isCodeFile: false };
  }
  if (lower.includes('artifacts/stories/') || lower.includes('artifacts/user-stories/') || /^us-/i.test(baseName)) {
    return { kindLabel: '用户故事', moduleArea: '用户故事', isCodeFile: false };
  }
  if (lower.includes('artifacts/features/') || /^stu\d+/i.test(baseName) || /^feat-/i.test(baseName)) {
    return { kindLabel: '产品特性', moduleArea: '产品特性定义', isCodeFile: false };
  }
  if (lower.includes('artifacts/scenarios/') || lower.includes('artifacts/e2e/') || /^(?:s-\d+|e2e-)/i.test(baseName)) {
    return { kindLabel: '验证场景', moduleArea: '业务验证场景', isCodeFile: false };
  }
  if (lower.includes('artifacts/specs/') || lower.includes('artifacts/plans/') || lower.startsWith('plans/') || /^(?:spec-|plan-)/i.test(baseName)) {
    return { kindLabel: '实施规格', moduleArea: '实施规格与变更计划', isCodeFile: false };
  }
  if (lower.includes('artifacts/design/') || lower.includes('artifacts/architecture/') || lower.includes('artifacts/domain/') || /^adr-/i.test(baseName)) {
    return { kindLabel: '设计方案', moduleArea: '架构与交互设计', isCodeFile: false };
  }
  if (['.xlsx', '.xls', '.csv', '.tsv'].includes(ext)) {
    return { kindLabel: '数据表格', moduleArea: '业务数据表格', isCodeFile: false };
  }
  if (['.html', '.htm'].includes(ext)) {
    return {
      kindLabel: lower.includes('prototype') || lower.includes('/ui/') ? '界面视图' : '网页报告',
      moduleArea: '工作台界面组件',
      isCodeFile: lower.includes('/ui/'),
    };
  }
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$/i.test(norm)) {
    return { kindLabel: '验证脚本', moduleArea: '自动化验证脚本', isCodeFile: true };
  }
  if (lower.includes('/ui/') || ext === '.css') {
    return { kindLabel: '界面组件', moduleArea: '工作台界面组件', isCodeFile: true };
  }
  if (['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.go', '.rs', '.java'].includes(ext)) {
    return { kindLabel: '代码实现', moduleArea: '业务逻辑实现', isCodeFile: true };
  }
  if (['.json', '.yaml', '.yml', '.toml'].includes(ext)) {
    return { kindLabel: '工程配置', moduleArea: '工程与发布配置', isCodeFile: false };
  }
  if (['.md', '.mdx', '.txt'].includes(ext)) {
    return { kindLabel: '规范文档', moduleArea: '说明与规范文档', isCodeFile: false };
  }
  return { kindLabel: '项目文件', moduleArea: '业务逻辑实现', isCodeFile: Boolean(ext) };
}

export function describeDocumentIdentity(relPath = '', rawTitle = '') {
  const { norm, segs, baseName, ext, stem } = splitPathParts(relPath);
  const lowerBase = baseName.toLowerCase();
  const meta = inferFileKindAndModuleArea(norm);
  const cleanedRaw = stripLeadingMachineIdPrefix(rawTitle);

  const isMeaningfulProseTitle = Boolean(
    cleanedRaw
    && cleanedRaw.toLowerCase() !== lowerBase
    && cleanedRaw.toLowerCase() !== stem.toLowerCase()
    && cleanedRaw.toLowerCase() !== norm.toLowerCase()
    && !BARE_MACHINE_ID_RE.test(cleanedRaw),
  );

  if (isMeaningfulProseTitle) {
    return {
      title: cleanedRaw,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  if (lowerBase === 'skill.md') {
    const parentSkill = segs.length >= 2 ? segs[segs.length - 2] : '';
    return {
      title: parentSkill && !/^skills?$/i.test(parentSkill) ? `${parentSkill} 技能指令` : '技能指令说明',
      isCodeFileName: false,
      moduleArea: '技能指令与规则',
      kindLabel: '技能指令',
      baseName,
    };
  }

  if (lowerBase.startsWith('pnpm-') && (lowerBase.endsWith('.yaml') || lowerBase.endsWith('.yml'))) {
    return {
      title: '工作区多包编排配置',
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: '工程配置',
      baseName,
    };
  }

  if (WELL_KNOWN_FILE_TITLES[lowerBase]) {
    return {
      title: WELL_KNOWN_FILE_TITLES[lowerBase].title,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: WELL_KNOWN_FILE_TITLES[lowerBase].kindLabel,
      baseName,
    };
  }

  if (meta.isCodeFile) {
    return {
      title: baseName || cleanedRaw || norm || '未命名脚本',
      isCodeFileName: true,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  if (cleanedRaw && !BARE_MACHINE_ID_RE.test(cleanedRaw)) {
    return {
      title: cleanedRaw,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: meta.kindLabel,
      baseName,
    };
  }

  const fallbackName = (ext === '.md' || ext === '.mdx') && stem ? stem : (baseName || cleanedRaw || norm || '未命名文档');
  return {
    title: stripLeadingMachineIdPrefix(fallbackName) || fallbackName,
    isCodeFileName: meta.isCodeFile,
    moduleArea: meta.moduleArea,
    kindLabel: meta.kindLabel,
    baseName,
  };
}

export function humanizeDocumentBaseTitle(relPath = '', rawTitle = '') {
  return describeDocumentIdentity(relPath, rawTitle).title;
}

export function classifyCapabilityModule(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const lower = norm.toLowerCase();
  if (!lower) return '业务逻辑实现';

  if (/\/ui\/|\.css$|index\.html$|prototypes\/.*\.html$/i.test(norm)) {
    return '工作台界面交互';
  }
  if (/(?:^|\/)(?:server|studio-collector-server|webapp-supervisor|app-installer)\.mjs$/i.test(norm)) {
    return '本地服务与接口守卫';
  }
  if (/execution-driver|(?:^|\/)(?:stage-pipeline|runtime-bridge|runtime-store|session-fleet|task-session-binding|handoff-collector|stb-bridge)\.mjs$/i.test(norm)) {
    return '智能体执行驱动与流水线';
  }
  if (/artifacts\/requirements\/|requirements-manager\.mjs$|requirements-ledger/i.test(norm)) {
    return '业务需求台账';
  }
  if (/artifacts\/(?:user-)?stories\/|user-story/i.test(norm)) {
    return '用户故事';
  }
  if (/artifacts\/features\/|artifacts\/prd/i.test(norm)) {
    return '产品特性定义';
  }
  if (/artifacts\/scenarios\/|artifacts\/e2e\/|blind-eval/i.test(norm)) {
    return '业务验证场景';
  }
  if (/artifacts\/(?:design|architecture|domain)\/|archify|graph-layout\.mjs$|diagram-svg\.mjs$/i.test(norm)) {
    return '架构与交互设计';
  }
  if (/artifacts\/(?:specs|plans)\/|^plans\//i.test(norm)) {
    return '实施规格与变更计划';
  }
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$|artifacts\/tests\/|test-suite-runner\.mjs$/i.test(norm)) {
    return '自动化验证用例';
  }
  if (/(?:^|\/)skills\/|skill\.md$|\.agents\/|\.claude\/|(?:^|\/)(?:agents|claude)\.md$/i.test(norm)) {
    return '技能指令与规则';
  }
  if (/(?:^|\/)(?:package\.json|pnpm-[^/]+|plugin\.json|artifact-graph\.config\.ya?ml|public-release\.json|profile\.json|mkdocs\.yml)|\.projen|release-skill|^scripts\//i.test(norm)) {
    return '工程与发布配置';
  }
  if (/\.(?:xlsx|xls|csv|tsv)$|sheet-guard\.mjs$/i.test(norm)) {
    return '业务数据表格';
  }
  if (/\.(?:md|mdx|txt)$|^docs\/|(?:^|\/)(?:readme|user-guide|changelog)\.md$/i.test(norm)) {
    return '说明与规范文档';
  }
  return '业务逻辑实现';
}

export function summarizePathsByCapability(paths, { maxAreas = 3, verb = '涉及' } = {}) {
  if (!Array.isArray(paths) || paths.length === 0) return '';
  const uniquePaths = [];
  const seen = new Set();
  for (const raw of paths) {
    const clean = String(raw ?? '').replace(/\\/g, '/').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    uniquePaths.push(clean);
  }
  const total = uniquePaths.length;
  if (total === 0) return '';

  const areaCounts = new Map();
  for (const p of uniquePaths) {
    const area = classifyCapabilityModule(p);
    areaCounts.set(area, (areaCounts.get(area) || 0) + 1);
  }
  const orderedAreas = [...areaCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  const countSuffix = total === 1 ? '（1 处）' : `（共 ${total} 处改动）`;
  if (orderedAreas.length === 1) {
    return `${verb}${orderedAreas[0]}${countSuffix}`;
  }
  const cap = Math.max(1, Number(maxAreas) || 3);
  if (orderedAreas.length <= cap) {
    return `${verb}${orderedAreas.join('、')}${countSuffix}`;
  }
  return `${verb}${orderedAreas.slice(0, cap).join('、')}等 ${orderedAreas.length} 个模块${countSuffix}`;
}

function capitalizeWord(word = '') {
  const s = String(word || '');
  return s ? `${s[0].toUpperCase()}${s.slice(1).toLowerCase()}` : '';
}

export function humanizeModelLabel(modelId, host = '') {
  const raw = String(modelId ?? '').trim();
  if (!raw) {
    const hostFallback = String(host ?? '').trim();
    return hostFallback ? `${hostFallback} 默认模型` : '';
  }
  let core = raw
    .replace(/[-_]+(?:minimal|low|medium|x*high|max|preview|latest)$/i, '')
    .replace(/[-_]+tiered$/i, '')
    .replace(/[-_]+(?:minimal|low|medium|x*high|max)$/i, '');

  const geminiMatch = /^gemini[-_]*(\d+(?:\.\d+)?)(?:[-_]+(.+))?$/i.exec(core);
  if (geminiMatch) {
    const ver = geminiMatch[1];
    const rest = (geminiMatch[2] || '').toLowerCase();
    if (rest.includes('carbon') || rest.includes('pro') || rest.includes('ultra')) return `Gemini ${ver} Pro`;
    if (rest.includes('lite')) return `Gemini ${ver} Flash-Lite`;
    if (rest.includes('hydrogen') || rest.includes('flash')) return `Gemini ${ver} Flash`;
    return `Gemini ${ver}`;
  }

  const claudeTierFirst = /^claude[-_]+(opus|sonnet|haiku)[-_]+(\d+)(?:[-_.](\d+))?(?:[-_]+\d{8})?$/i.exec(core);
  if (claudeTierFirst) {
    const tier = capitalizeWord(claudeTierFirst[1]);
    const ver = claudeTierFirst[3] ? `${claudeTierFirst[2]}.${claudeTierFirst[3]}` : claudeTierFirst[2];
    return `Claude ${tier} ${ver}`;
  }

  const claudeVerFirst = /^claude[-_]+(\d+)(?:[-_.](\d+))?[-_]+(opus|sonnet|haiku)(?:[-_]+\d{8})?$/i.exec(core);
  if (claudeVerFirst) {
    const tier = capitalizeWord(claudeVerFirst[3]);
    const ver = claudeVerFirst[2] ? `${claudeVerFirst[1]}.${claudeVerFirst[2]}` : claudeVerFirst[1];
    return `Claude ${tier} ${ver}`;
  }

  const gptMatch = /^gpt[-_]+(\d+(?:\.\d+)?)(?:[-_]+(codex|mini|nano|pro))?/i.exec(core);
  if (gptMatch) {
    const ver = gptMatch[1];
    const sub = (gptMatch[2] || '').toLowerCase();
    const subLabel = sub === 'codex' ? ' Codex' : sub ? ` ${capitalizeWord(sub)}` : '';
    return `GPT-${ver}${subLabel}`;
  }

  if (/^deepseek[-_]+reasoner/i.test(core)) return 'DeepSeek R1';
  if (/^deepseek[-_]+chat/i.test(core)) return 'DeepSeek V3';
  if (/^codex$/i.test(core)) return 'OpenAI Codex';

  const cleanTokens = core.split(/[-_]+/).filter(Boolean).map(tok => {
    if (/^(?:gpt|api|cli|ai|ui|v\d+)$/i.test(tok)) return tok.toUpperCase();
    if (/^\d/.test(tok)) return tok;
    return capitalizeWord(tok);
  });
  return cleanTokens.join(' ') || raw;
}

export function humanizeReleaseLabel(releaseId, version = '', projectTitle = '') {
  const cleanVer = String(version ?? '').trim();
  const cleanRel = String(releaseId ?? '').trim();
  const cleanProj = String(projectTitle ?? '').trim();

  let verPart = '';
  if (cleanVer && !/^rel-/i.test(cleanVer)) {
    if (/正式版|候选版|预览版|版$/.test(cleanVer)) {
      verPart = cleanVer;
    } else {
      const normalizedV = /^v\d/i.test(cleanVer) ? cleanVer : (/^\d/.test(cleanVer) ? `v${cleanVer}` : cleanVer);
      verPart = `${normalizedV} 正式版`;
    }
  } else {
    const embeddedVer = /(?:^|[-_])(v\d+(?:\.\d+)*)(?:[-_]|$)/i.exec(cleanRel);
    verPart = embeddedVer ? `${embeddedVer[1].toLowerCase()} 正式版` : 'v1.0 正式版';
  }

  return cleanProj ? `${cleanProj}（${verPart}）` : verPart;
}

const ENGLISH_ROLE_PHRASES = [
  [/\bui\s+architecture\b/gi, '界面架构'],
  [/\bfrontend\s+ui\b/gi, '前端界面'],
  [/\bclean\s+shell\b/gi, '干净外壳'],
  [/\bbackend\s+api\b/gi, '后端接口'],
  [/\bbackend\s+projection\b/gi, '后端数据投影'],
  [/\be2e\s+test\b/gi, '端到端测试'],
  [/\bartifact\s+contract\b/gi, '制品契约'],
  [/\bblind\s+walk(?:er)?\b/gi, '盲测走查'],
  [/\bblueprint\s+baseline\b/gi, '蓝图基线'],
  [/\btest\s+runner\b/gi, '测试运行器'],
  [/\btest\s+contract\b/gi, '测试契约'],
  [/\buser\s+journeys?\b/gi, '用户旅程'],
  [/\bcodebase\b/gi, '代码库'],
  [/\brequirements?\b/gi, '需求管理'],
  [/\binteraction\b/gi, '交互'],
  [/\bremediation\b/gi, '问题修复'],
  [/\bvisual\b/gi, '视觉排版'],
  [/\bovernight\b/gi, '长程巡检'],
  [/\bui\b/gi, '界面'],
  [/\bfrontend\b/gi, '前端'],
  [/\bbackend\b/gi, '后端'],
  [/\barchitecture\b/gi, '架构'],
  [/\bapi\b/gi, '接口'],
  [/\bdatabase\b/gi, '数据存储'],
  [/\bsecurity\b/gi, '安全边界'],
  [/\bresearcher\b/gi, '调研'],
  [/\bexplorer\b/gi, '盘点'],
  [/\breviewer\b/gi, '独立审阅'],
  [/\bauditor\b/gi, '合规审计'],
  [/\bdebugger\b/gi, '故障排查'],
  [/\btester\b/gi, '验证测试'],
  [/\bverifier\b/gi, '结果核验'],
  [/\bqualifier\b/gi, '资格核验'],
  [/\bmaintainer\b/gi, '维护升级'],
  [/\bengineer\b/gi, '研发实现'],
  [/\bimplementer\b/gi, '功能实现'],
  [/\bbuilder\b/gi, '模块构建'],
  [/\bworker\b/gi, '执行子会话'],
  [/\bcoordinator\b/gi, '主控统筹'],
];

export function humanizeSessionDuty(rawDuty = '', sessionId = '', { isParent = false } = {}) {
  const clean = String(rawDuty ?? '').replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanSid = String(sessionId ?? '').trim();

  if (!clean || clean === cleanSid || /^(?:sess-|conv-|agent-|subagent-|[0-9a-f]{8}-[0-9a-f-]{12,})/i.test(clean)) {
    return isParent ? '主控统筹会话' : '专项执行子会话';
  }
  if (/[\u4e00-\u9fff]/.test(clean)) {
    return clean;
  }

  let translated = clean.replace(/\s*(?:&|\band\b|,|\/)\s*/gi, '与');
  let hitCount = 0;
  for (const [re, zh] of ENGLISH_ROLE_PHRASES) {
    if (re.test(translated)) {
      hitCount++;
      translated = translated.replace(re, zh);
    }
  }
  if (hitCount > 0 && !/[A-Za-z]{4,}/.test(translated)) {
    return translated.replace(/\s+/g, '').replace(/与{2,}/g, '与').replace(/^与|与$/g, '') || clean;
  }
  if (hitCount > 0) {
    return translated.replace(/\s{2,}/g, ' ').replace(/与{2,}/g, '与').replace(/^与|与$/g, '').trim() || clean;
  }
  return isParent ? `主控统筹（${clean}）` : `专项子会话（${clean}）`;
}

export function cleanChangeReasonText(rawReason = '', titleMap = null) {
  let txt = String(rawReason ?? '').replace(/\u00b7/g, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  if (!txt) return '';
  if (titleMap && typeof titleMap.get === 'function') {
    txt = txt.replace(/\b(REQ-[A-Za-z0-9_-]+|STU\d+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?\b/g, (full, code) => {
      let hit = titleMap.get(code) || titleMap.get(code.toUpperCase());
      if (!hit && code.length >= 12) {
        const upperPrefix = code.toUpperCase();
        for (const [k, v] of titleMap.entries()) {
          if (k.toUpperCase().startsWith(upperPrefix)) {
            hit = v;
            break;
          }
        }
      }
      return hit ? `「${hit}」` : full;
    });
  }
  txt = txt
    .replace(/[（(]([^）)「」]*?\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)\b[^）)「」]*?)[)）]/gi, (_m, inner) => {
      const stripped = inner
        .replace(/\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)\b(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?/gi, '')
        .replace(/^[\s,、/\u00b7\-—:：]+|[\s,、/\u00b7\-—:：]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return stripped ? `（${stripped}）` : '';
    })
    .replace(/\s*[\/、,，]\s*\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?\b(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?/gi, '')
    .replace(/\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?\s*[\/、,，]?\s*/gi, '')
    .replace(/§\d+\s*HANDOFF_NOTE/gi, '交接说明')
    .replace(/\bJSON\s+ABI\b/gi, '结构化调用协议')
    .replace(/\bABI\b/g, '接口调用协议')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、/—\-:：]+|[\s,，、/—\-:：]+$/g, '')
    .trim();
  return txt;
}

export function summarizeStructuredJsonForHumans(parsedJson, fallbackTitle = '') {
  const titleHint = stripLeadingMachineIdPrefix(fallbackTitle) || '结构化记录';
  if (!parsedJson || typeof parsedJson !== 'object') {
    return { headline: `${titleHint}：暂无可解析的结构化条目`, bullets: [] };
  }

  if (Array.isArray(parsedJson)) {
    return {
      headline: `${titleHint}：共包含 ${parsedJson.length} 条记录`,
      bullets: parsedJson.slice(0, 4).map((item, idx) => {
        if (item && typeof item === 'object') {
          const itemLabel = stripLeadingMachineIdPrefix(item.title || item.description || item.summary || item.name || '');
          return itemLabel || `第 ${idx + 1} 条记录`;
        }
        return String(item ?? `第 ${idx + 1} 条记录`);
      }),
    };
  }

  // 1. SFT 测试运行收据 (sft-runs.json / results / runs)
  const latestRunObj = Array.isArray(parsedJson.runs) && parsedJson.runs.length > 0
    ? parsedJson.runs[parsedJson.runs.length - 1]
    : parsedJson;
  const runList = Array.isArray(latestRunObj?.items)
    ? latestRunObj.items
    : (Array.isArray(latestRunObj?.results) ? latestRunObj.results : null);
  if (runList && (latestRunObj.verdict !== undefined || latestRunObj.passed !== undefined || Array.isArray(parsedJson.runs))) {
    let passed = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of runList) {
      const disp = String(r?.disposition || '').toLowerCase();
      const verd = String(r?.verdict || '').toLowerCase();
      if (disp.includes('skip') || verd === 'skipped' || verd === 'not-evaluated') skipped++;
      else if (r?.passed === true || verd === 'passed' || verd === 'pass') passed++;
      else failed++;
    }
    const parts = [`共核验 ${runList.length} 项`, `通过 ${passed} 项`];
    if (skipped > 0) parts.push(`按范围跳过 ${skipped} 项`);
    if (failed > 0) parts.push(`未通过 ${failed} 项`);
    const bullets = runList.slice(0, 5).map(r => {
      const label = stripLeadingMachineIdPrefix(r.title || r.description || r.reason || '') || '验证项';
      const st = (String(r?.disposition || '').includes('skip') || r?.verdict === 'not-evaluated')
        ? '已跳过'
        : (r?.passed === true || r?.verdict === 'passed' ? '通过' : '未通过');
      return `${st}：${label}`;
    });
    return {
      headline: `自动化实测收据：${parts.join('，')}`,
      bullets,
    };
  }

  // 2. SFT 测试验收方案 (acceptanceCriteria)
  if (Array.isArray(parsedJson.acceptanceCriteria)) {
    const acs = parsedJson.acceptanceCriteria;
    const planItems = Array.isArray(parsedJson.items) ? parsedJson.items : [];
    const bullets = acs.slice(0, 5).map((ac, i) => {
      const desc = stripLeadingMachineIdPrefix(ac?.description || ac?.title || '') || `验收条件 ${i + 1}`;
      return ac?.requireDirectBehavior ? `${desc}（要求直接行为验证）` : desc;
    });
    return {
      headline: `测试验收方案：共定义 ${acs.length} 条验收标准${planItems.length ? `与 ${planItems.length} 项测试任务` : ''}`,
      bullets,
    };
  }

  // 3. 制品与代码版本锁 (locks)
  if (Array.isArray(parsedJson.locks)) {
    const locks = parsedJson.locks;
    const implCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('implement')).length;
    const verCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('verif')).length;
    const detailParts = [`共锁定 ${locks.length} 条追溯关系`];
    if (implCount || verCount) {
      detailParts.push(`含代码实现 ${implCount} 条、测试验证 ${verCount} 条`);
    }
    return {
      headline: `制品与代码版本锁：${detailParts.join('，')}`,
      bullets: locks.slice(0, 4).map(l => {
        const art = humanizeDocumentBaseTitle(l?.artifact?.path || '', '');
        const src = humanizeDocumentBaseTitle(l?.source?.path || '', '');
        return art && src ? `${art} ← ${src}` : (art || src || '已锁定文件哈希');
      }),
    };
  }

  // 4. 跨项目需求拆派清单 (portfolio-allocations)
  if (Array.isArray(parsedJson.items) && parsedJson.items.some(it => it && ('allocations' in it || 'disposition' in it))) {
    const items = parsedJson.items;
    const activeCount = items.filter(it => !['deferred', 'merged', 'abandoned'].includes(String(it?.disposition || ''))).length;
    return {
      headline: `跨项目需求拆派清单：共登记 ${items.length} 项需求（活跃交付 ${activeCount} 项）`,
      bullets: items.slice(0, 5).map(it => `${stripLeadingMachineIdPrefix(it?.title || '') || '需求条目'}：${formatHumanStatus(it?.disposition || 'allocated')}`),
    };
  }

  // 5. 上游规划绑定清单 (upstream-bindings)
  if (Array.isArray(parsedJson.bindings)) {
    return {
      headline: `上游规划绑定清单：共关联 ${parsedJson.bindings.length} 项上游设计依据`,
      bullets: parsedJson.bindings.slice(0, 5).map(b => stripLeadingMachineIdPrefix(b?.upstreamTitle || b?.localTitle || '') || humanizeDocumentBaseTitle(b?.localPath || '')),
    };
  }

  // 6. 失效清单 / 变更分流记录
  if (Array.isArray(parsedJson.items) && parsedJson.items.length > 0) {
    return {
      headline: `${titleHint}：共记录 ${parsedJson.items.length} 个事项`,
      bullets: parsedJson.items.slice(0, 5).map((it, idx) => (
        stripLeadingMachineIdPrefix(it?.title || it?.summary || it?.description || it?.reason || '')
        || humanizeDocumentBaseTitle(it?.path || it?.filePath || '', '')
        || `第 ${idx + 1} 项`
      )),
    };
  }

  // 7. 插件或包配置 (package.json / plugin.json)
  if (typeof parsedJson.name === 'string' && (parsedJson.version || parsedJson.description || parsedJson.displayName)) {
    const label = parsedJson.displayName || parsedJson.description || parsedJson.name;
    const ver = parsedJson.version ? `（版本 v${String(parsedJson.version).replace(/^v/i, '')}）` : '';
    const bullets = [];
    if (parsedJson.description && parsedJson.description !== label) bullets.push(String(parsedJson.description));
    if (parsedJson.scripts && typeof parsedJson.scripts === 'object') {
      bullets.push(`内置可执行脚本 ${Object.keys(parsedJson.scripts).length} 项`);
    }
    if (parsedJson.dependencies && typeof parsedJson.dependencies === 'object') {
      bullets.push(`声明运行依赖 ${Object.keys(parsedJson.dependencies).length} 项`);
    }
    return {
      headline: `${stripLeadingMachineIdPrefix(label)}${ver}`,
      bullets,
    };
  }

  // 8. 通用业务摘要回退（不罗列内部字段英文键名）
  const explicitProse = parsedJson.summary || parsedJson.description || parsedJson.reason || parsedJson.message || parsedJson.title || '';
  if (typeof explicitProse === 'string' && explicitProse.trim().length >= 4) {
    return {
      headline: stripLeadingMachineIdPrefix(explicitProse.trim()),
      bullets: [],
    };
  }

  const entryCount = Object.keys(parsedJson).filter(k => !k.startsWith('_') && k !== '$schema').length;
  return {
    headline: `${titleHint}（共记录 ${entryCount} 项配置与状态信息）`,
    bullets: [],
  };
}

export function normalizeDisambigTitle(title = '') {
  return String(title ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function extractPathDisambiguator(relPath = '', fallbackId = '') {
  const { segs, baseName } = splitPathParts(relPath);
  const verMatch = /(?:^|[-_.])(v\d+(?:\.\d+)*)(?:[-_.]|$)/i.exec(baseName) || /(?:^|\/)(v\d+(?:\.\d+)*)(?:\/|$)/i.exec(relPath);
  if (verMatch) return verMatch[1].toLowerCase();
  if (segs.length >= 2) {
    const parent = segs[segs.length - 2];
    if (parent && !['src', 'artifacts', 'docs', 'test', 'tests'].includes(parent.toLowerCase())) {
      return parent;
    }
    if (segs.length >= 3) {
      return `${segs[segs.length - 3]}/${parent}`;
    }
    return parent;
  }
  const cleanId = String(fallbackId ?? '').trim();
  return cleanId ? `#${cleanId.replace(/^#+/, '')}` : '';
}

export function computeDisambiguatedLabels(items, {
  getTitle = item => item?.displayTitle || item?.title || '',
  getId = item => item?.id || item?.code || item?.uid || '',
  getContextHint = item => extractPathDisambiguator(item?.path || item?.relPath || item?.sourcePath || '', ''),
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const groups = new Map();
  const entries = items.map((item, index) => {
    const rawTitle = String(getTitle(item, index) ?? '').trim() || '未命名条目';
    const norm = normalizeDisambigTitle(rawTitle);
    const id = String(getId(item, index) ?? '').trim();
    const contextHint = String(getContextHint?.(item, index) ?? '').trim();
    const rec = { item, index, title: rawTitle, norm, id, contextHint };
    if (!groups.has(norm)) groups.set(norm, []);
    groups.get(norm).push(rec);
    return rec;
  });

  return entries.map(rec => {
    const peers = groups.get(rec.norm) || [rec];
    if (peers.length <= 1) {
      return {
        title: rec.title,
        isColliding: false,
        disambigSuffix: '',
        fullLabel: rec.title,
      };
    }

    let hint = rec.contextHint;
    const sameHintPeers = hint ? peers.filter(p => p.contextHint === hint) : peers;
    if (!hint || sameHintPeers.length > 1) {
      const compactId = rec.id
        ? `#${rec.id.replace(/^[a-z_]+:/i, '').replace(/^#+/, '')}`
        : `#${peers.indexOf(rec) + 1}`;
      hint = hint && sameHintPeers.length > 1 && compactId
        ? `${hint} / ${compactId}`
        : compactId;
    }

    return {
      title: rec.title,
      isColliding: true,
      disambigSuffix: hint,
      fullLabel: `${rec.title}（${hint}）`,
    };
  });
}

export function disambiguateItems(items, getTitle, getDisambiguator) {
  return computeDisambiguatedLabels(items, {
    getTitle,
    getId: (item, idx) => item?.id || item?.code || item?.uid || String(idx + 1),
    getContextHint: getDisambiguator,
  });
}

export function formatEntityHoverTooltip({ title = '', id = '', path = '', extra = null } = {}) {
  const lines = [];
  const cleanTitle = String(title ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanId = String(id ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanPath = String(path ?? '').replace(/\u00b7/g, ' ').trim();

  if (cleanTitle) lines.push(cleanTitle);
  if (cleanId && cleanId !== cleanTitle) lines.push(`标识：${cleanId}`);
  if (cleanPath && cleanPath !== cleanId) lines.push(`位置：${cleanPath}`);

  if (Array.isArray(extra)) {
    for (const line of extra) {
      const s = String(line ?? '').replace(/\u00b7/g, ' ').trim();
      if (s) lines.push(s);
    }
  } else if (typeof extra === 'string' && extra.trim()) {
    lines.push(extra.replace(/\u00b7/g, ' ').trim());
  }

  return lines.join('\n');
}
