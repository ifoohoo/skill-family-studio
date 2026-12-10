// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 文档三层标识、文件类别推断与基础状态文案纯函数（前后端同构，零 Node 内置依赖）。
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
  'pnpm-lock.yaml': { title: '依赖版本锁文件', kindLabel: '工程配置' },
  'pnpm-workspace.yaml': { title: '多包工作区配置', kindLabel: '工程配置' },
  'skill-family.identity-record.json': { title: '项目身份档案', kindLabel: '工程配置' },
  'skill-family.managed-file-lock.json': { title: '受管文件锁配置', kindLabel: '工程配置' },
  'skill-family.migration.json': { title: '项目迁移记录', kindLabel: '工程配置' },
  'skill-family.project-manifest.json': { title: '项目清单配置', kindLabel: '工程配置' },
  'skill-family.release-integration.json': { title: '发布集成配置', kindLabel: '工程配置' },
});

const LEADING_MACHINE_ID_RE = /^(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+)\s*(?:[:：\-—|]\s*|\s+(?=[\u4e00-\u9fff]))/i;

const BARE_MACHINE_ID_RE = /^(?:REQ-[A-Za-z0-9_-]+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_.-]+|CHG-[A-Za-z0-9_-]+|STU\d+|FEAT-?\d+|S-\d+|LC-\d+|PLAN-[A-Za-z0-9_.-]+|TC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|ADR-[A-Za-z0-9_-]+|CRIT-?\d+|RUN-?\d+|case-[a-z0-9_-]+|rel-[a-z0-9_-]+)$/i;

const TRAILING_PAREN_MACHINE_ID_RE = /\s*[（(]\s*(?:REQ|US|SPEC|CHG|TC|E2E|ADR|PLAN)-[A-Za-z0-9_.-]+[^）)]*[）)]\s*$/i;

export function formatHumanStatus(rawStatus) {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return '';
  const exact = STATUS_LABELS_ZH[raw] || STATUS_LABELS_ZH[raw.toLowerCase()];
  if (exact) return exact;
  return raw.replace(/\u00b7/g, ' | ');
}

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

export function splitPathParts(relPath = '') {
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
    return { kindLabel: '场景剧本', moduleArea: '业务场景剧本', isCodeFile: false };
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

  if (WELL_KNOWN_FILE_TITLES[lowerBase]) {
    return {
      title: WELL_KNOWN_FILE_TITLES[lowerBase].title,
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: WELL_KNOWN_FILE_TITLES[lowerBase].kindLabel,
      baseName,
    };
  }

  if (lowerBase.startsWith('pnpm-') && (lowerBase.endsWith('.yaml') || lowerBase.endsWith('.yml'))) {
    return {
      title: lowerBase.includes('lock') ? '依赖版本锁文件' : '多包工作区配置',
      isCodeFileName: false,
      moduleArea: meta.moduleArea,
      kindLabel: '工程配置',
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
