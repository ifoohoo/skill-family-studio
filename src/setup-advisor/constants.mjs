// @requirement REQ-STUDIO-019
// @feature STU006
// @feature STU004
// @feature STU022
// @scenario S-027

// 宿主展示标签、工作流扩展清单与路径安全常量。

export const MAX_MANIFEST_BYTES = 256 * 1024;

export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SKIP_CHILD_DIRS = new Set([
  'node_modules', '.git', 'dist', '.cache', '.artifact-graph', '.artifacts',
  '.runs', '.skill-family-studio', '.release-skill', '.worktrees', '.tmp',
]);

export const HOST_DISPLAY_LABELS = Object.freeze({
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'kimi-code': 'Kimi Code',
  'deepseek-harness': 'DeepSeek Harness（dsh）',
  antigravity: 'Antigravity (CLI)',
});

export const MANAGED_HOST_BINS = Object.freeze([
  { hostId: 'claude-code', bin: 'claude' },
  { hostId: 'codex', bin: 'codex' },
  { hostId: 'kimi-code', bin: 'kimi' },
  { hostId: 'deepseek-harness', bin: 'dsh' },
  { hostId: 'antigravity', bin: 'agy' },
]);

export const REQUIRED_WORKFLOW_PLUGINS = Object.freeze([
  Object.freeze({
    pluginId: 'artifact-chain-assistant',
    displayName: '需求与规格编排',
    tier: 'required',
    marketplaceName: 'artifact-skill-set',
    marketplaceSource: 'https://github.com/ifoohoo/artifact-skill-set.git',
    pluginSelector: 'artifact-chain-assistant@artifact-skill-set',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/artifact-chain-assistant/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: Object.freeze({
      bin: 'artifact-graph',
      npmPackage: 'artifact-graph',
      displayName: '制品图谱命令 (artifact-graph)',
    }),
    skillSignatures: Object.freeze(['spec-author', 'artifact-audit', 'artifact-chain-requirements']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'skill-family-test',
    displayName: '自动化测试与视觉签收',
    tier: 'required',
    marketplaceName: 'skill-family-hub',
    marketplaceSource: 'https://github.com/ifoohoo/skill-family-hub.git',
    pluginSelector: 'skill-family-test@skill-family-hub',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/skill-family-test/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: Object.freeze({
      bin: 'sft',
      npmPackage: 'skill-family-test',
      displayName: '测试签收命令 (sft)',
    }),
    skillSignatures: Object.freeze(['skill-family-test-plan', 'skill-family-test-run']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'release-skill',
    displayName: '受控发版与核验',
    tier: 'recommended',
    marketplaceName: 'skill-family-hub',
    marketplaceSource: 'https://github.com/ifoohoo/skill-family-hub.git',
    pluginSelector: 'release-skill@skill-family-hub',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/release-skill/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: null,
    skillSignatures: Object.freeze(['release-prepare', 'release-verify']),
    hasKimiPlugin: true,
  }),
  Object.freeze({
    pluginId: 'humanize-rewrite',
    displayName: '中文自然表达润色',
    tier: 'recommended',
    marketplaceName: 'humanize-rewrite',
    marketplaceSource: 'https://github.com/ifoohoo/humanize-rewrite.git',
    pluginSelector: 'humanize-rewrite@humanize-rewrite',
    githubArchiveUrl: 'https://codeload.github.com/ifoohoo/humanize-rewrite/tar.gz/refs/heads/main',
    archiveSubdir: '.',
    companionCli: null,
    skillSignatures: Object.freeze(['humanize-rewrite', 'shuorenhua']),
    hasKimiPlugin: false,
  }),
]);

export const INSTALL_GUIDANCE_SUPPORTED_HOSTS = Object.freeze([
  {
    hostId: 'claude-code',
    label: 'Claude Code',
    cliBinary: 'claude',
    oneClickSupported: true,
    installHint: '支持确认后一键安装 Claude Code，装完完成一次账号登录即可使用',
  },
  {
    hostId: 'codex',
    label: 'Codex',
    cliBinary: 'codex',
    oneClickSupported: true,
    installHint: '支持确认后一键安装 OpenAI Codex，装完完成一次账号登录即可使用',
  },
  {
    hostId: 'kimi-code',
    label: 'Kimi Code',
    cliBinary: 'kimi',
    oneClickSupported: false,
    installHint: '按官方说明安装 Kimi Code 并登录后，点「重新检测」',
  },
  {
    hostId: 'deepseek-harness',
    label: 'DeepSeek Harness（dsh）',
    cliBinary: 'dsh',
    oneClickSupported: false,
    installHint: '安装 @deepseek-ai/dsh（需另备 Node >= 24.9）后点「重新检测」',
  },
]);
