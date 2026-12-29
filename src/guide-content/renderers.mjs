// @feature STU002
// @feature STU006

// 操作手册 Markdown 渲染器与三视角补充导览模型。

import { STUDIO_GUIDE_MODEL } from './guide-model.mjs';
import { STUDIO_FIVE_BEAT_MANUAL_STEPS } from './manual-steps.mjs';

export function renderUserGuideMarkdown() {
  const m = STUDIO_GUIDE_MODEL;
  const lines = [
    `# ${m.title}`,
    '',
    `> ${m.subtitle}`,
    '',
    '## 这款工具解决什么问题',
    '',
    ...m.whyItExists.flatMap(p => [p, '']),
    ...(Array.isArray(m.quickGlossary) && m.quickGlossary.length > 0
      ? [
          '## 常见状态与徽章速查表',
          '',
          '| 状态或术语 | 含义 | 建议操作 |',
          '| --- | --- | --- |',
          ...m.quickGlossary.map(g => `| **${g.term}** | ${g.meaning} | ${g.action} |`),
          '',
        ]
      : []),
  ];

  const [prepChapter, ...stepChapters] = m.mainlineChapters;

  if (prepChapter) {
    lines.push(`## ${prepChapter.heading}`, '', prepChapter.lead, '');
    for (const sec of prepChapter.sections) {
      lines.push(`### ${sec.title}`, '', ...sec.points.map(pt => `- ${pt}`), '');
    }
  }

  lines.push(
    '### 3. 快速上手：直接对智能体说一句话即可',
    '',
    m.conversationalStart.intro,
    '',
    '| 想做什么 | 对智能体说的一句话示例 |',
    '| --- | --- |',
    ...m.conversationalStart.samplePrompts.map(s => `| ${s.intent} | ${s.say} |`),
    '',
    ...m.conversationalStart.behindTheScenes.map(step => `- ${step}`),
    '',
    '### 4. 两种工作模式（由智能体自动识别并配置）',
    '',
  );
  for (const mode of m.usageModes) {
    lines.push(
      `#### ${mode.title}`,
      '',
      `- **适用读者**：${mode.audience}`,
      `- **何时选用**：${mode.whenToUse}`,
      `- **工作方式**：${mode.howItWorks}`,
      '',
    );
  }

  for (const ch of stepChapters) {
    lines.push(`## ${ch.heading}`, '', ch.lead, '');
    for (const sec of ch.sections) {
      lines.push(`### ${sec.title}`, '', ...sec.points.map(pt => `- ${pt}`), '');
    }
  }

  lines.push(
    '## 分阶段核心操作速查表（从准备到交付审阅）',
    '',
    '工作台按「左栏切换项目与历史会话、双行顶栏查看产品生命周期与健康状态灯、阶段①居中构想、阶段②至⑤主操作区配合右侧常驻智能协助对话栏（窄屏自动切换为底部追问条与上拉面板）」组织主流程。操作每一步时，先看顶栏阶段进度与健康状态灯，再在主操作区或右侧对话栏中沟通、核对与运行。',
    '',
    '| 所属阶段 | 操作步骤 | 先看哪里 | 完成后界面变化 | 操作方法与保存方式 |',
    '| --- | --- | --- | --- | --- |',
    ...STUDIO_FIVE_BEAT_MANUAL_STEPS.map(s =>
      `| ${s.chapterTitle} | **${s.title}**（${s.moduleLabel}） | ${s.lookAtRegion}；${s.whyLookHere} | ${s.expectedSignal} | ${s.actionSummary}；${s.persistenceNote} |`,
    ),
    '',
  );

  lines.push('## 按角色选一条操作路线', '');
  for (const r of m.roleRoutes) {
    lines.push(`### ${r.roleTitle}`, '', `> ${r.when}`, '');
    for (const s of r.steps) {
      lines.push(`${s.step}. **${s.title}**：${s.detail}`);
    }
    lines.push('');
  }

  lines.push('## 逐页界面全拆解（每个区域是什么、什么时候看、怎么用）', '');
  for (const p of m.perPageAnatomy) {
    lines.push(`### ${p.page}`, '', `- **什么时候看这里**：${p.when}`, ...p.areas.map(a => `- ${a}`), '');
  }

  lines.push(
    '## 审阅状态流转、跨层对齐原理与防误操作速查',
    '',
    '### 1. 审阅五态流转图（自动感知与手动签收）',
    '',
    '```mermaid',
    'stateDiagram-v2',
    '  [*] --> pending: 初次进入',
    '  pending --> reviewing: 点「＋ 添加批注（自动转入审阅中）」',
    '  reviewing --> pending: 批注「标为已解决」/「删除」清空或点「重置待审」',
    '  pending --> approved: 点击「标为已通过」',
    '  reviewing --> approved: 点击「通过并看下一篇 →」',
    '  reviewing --> changes_requested: 点击「需修改」记入待改，或点击「保存意见并由智能体修订」交给智能体改稿',
    '  changes_requested --> reviewing: 智能体改完并保存文件后，自动回到审阅中待你确认',
    '  pending --> deferred: 点击「暂缓」',
    '```',
    '',
    '| 状态标识 | 触发条件 | 含义说明 |',
    '| --- | --- | --- |',
    ...m.statusRules.map(r => `| **${r.badge}** (\`${r.code}\`) | ${r.trigger} | ${r.meaning} |`),
    '',
    '### 2. 总体规划 ⇄ 详细设计 ⇄ 代码与测试三层双向核对图',
    '',
    '```mermaid',
    'flowchart LR',
    '  P["业务域规划仓<br/>(portfolio-allocations.json)"] <-->|"按内容摘要双向核对"| S["子项目详细设计<br/>(upstream-bindings.json)"]',
    '  S <-->|"关联实现代码与验证测试"| C["源码、测试与追溯基线锁<br/>(traceability-version-lock.json)"]',
    '  C -->|"代码与测试关联均已锁定"| T["🔗 traceability_locked"]',
    '  T -->|"再加上实测通过记录"| V["✅ verified_satisfied"]',
    '```',
    '',
    '| 完成度徽章 | 判定依据与含义 |',
    '| --- | --- |',
    ...m.alignmentGuide.satisfactionStates.map(s => `| **${s.badge}** (\`${s.code}\`) | ${s.meaning} |`),
    '',
    '| 提醒徽章与状态码 | 发现了什么问题 | 建议怎么处理 |',
    '| --- | --- | --- |',
    ...m.alignmentGuide.driftChecks.map(d => `| **${d.badge}** (\`${d.code}\`) | ${d.meaning} | ${d.action} |`),
    '',
    '### 3. 防误操作保护与快捷键速查',
    '',
    '| 快捷键或操作 | 执行效果与安全保护 |',
    '| --- | --- |',
    ...m.shortcutsAndGuards.map(row => `| \`${row.key}\` | ${row.desc} |`),
    '',
    '## 高频疑问解答 FAQ',
    '',
  );
  for (const f of m.faq) {
    lines.push(`### Q：${f.q}`, '', `A：${f.a}`, '');
  }
  lines.push(
    '<details>',
    '<summary>附录：命令行工具与 `.studio-workspace.json` 配置参考（日常由智能体自动处理，按需展开）</summary>',
    '',
    '```bash',
    '# 在本机应用目录安装桌面端入口（加上 --desktop-shortcut 可同时创建桌面快捷方式）',
    'npx skill-family-studio install-app --desktop-shortcut --json',
    '',
    '# 直接启动工作台独立窗口（默认打开上次使用的项目或 ~/SkillStudio/Projects）',
    'npx skill-family-studio app',
    '',
    '# 只读检查当前目录角色（单技能族项目 / 业务域规划项目 / 子技能族项目）与推荐启动参数',
    'npx skill-family-studio inspect-setup --root /absolute/project/path --json',
    '',
    '# 按单技能族项目或业务域多仓套组模式生成 .studio-workspace.json',
    'npx skill-family-studio init-workspace --root /absolute/project/path --mode related',
    '',
    '# 启动或复用本地工作台服务（若已运行的服务未包含当前项目，会自动分配新的空闲端口）',
    'npx skill-family-studio ensure --root /absolute/project/path --port 57630',
    '',
    '# 离线导出方案设计、跨项目核对与运行状态快照',
    'npx skill-family-studio snapshot --root /absolute/project/path',
    '',
    '# 检查本地 Node.js 版本、离线前端资源与项目识别状态',
    'npx skill-family-studio doctor --root /absolute/project/path',
    '```',
    '',
    '业务域多仓套组配置文件 `.studio-workspace.json` 示例（可放在业务域规划项目根目录，或同样写入 `artifact-graph.config.yaml` 顶层的 `studio` 配置项）：',
    '',
    '```json',
    '{',
    '  "schemaVersion": "1.0",',
    '  "role": "portfolio",',
    '  "title": "我的业务域规划工作区",',
    '  "scanRoots": ["..", "../sub-skills"],',
    '  "groupLabels": { "my-domain": "业务域技能族" },',
    '  "collections": [',
    '    { "id": "domain-stories", "kind": "lifecycle-story-pack", "storiesJson": "artifacts/stories/stories.json", "explanationsDir": "artifacts/stories/explanations" },',
    '    { "id": "business-diagrams", "kind": "archify-model-scenes", "manifestJson": "artifacts/diagrams/model-and-scenes.json" }',
    '  ]',
    '}',
    '```',
    '',
    '</details>',
  );
  return `${lines.join('\n')}\n`;
}

export const STUDIO_V1_TRI_SHELL_GUIDE = Object.freeze({
  title: 'Studio 三视角工作台操作导览',
  triViews: [
    {
      id: 'run',
      name: '日常运行',
      desc: '面向业务人员与日常使用者的简洁操作台：支持成组单据左右对照审阅（点击定位对应条目、批次内锁定版本、敏感底价自动涂黑保护）、独立安全分享页（独立端口与双口令保护、按表隔离访问权限、回退版本前自动检查下游依赖与未导出记录）、部门会议定稿意见直接导回，以及集中处理多条 `#RET` 异常退回记录。',
    },
    {
      id: 'wizard',
      name: '规则向导',
      desc: '分五步搭建可复用的业务规则：1. 引用 `@真实文件` 在本地隔离试跑，只读取表头结构不上传原表内容，公网环境下敏感列自动替换为仿真测试数据；2. 通过 `grill-me` 逐题问答补齐四项质量检查指标；3. 确认业务边界并锁定人工修改的关键数值（`lockedUserEdits`），防止后续被覆盖；4. 基于独立测试题库（`eval-vault`）开展不带参考答案的人工盲测与纠偏；5. 通过三项核心指标核验与运行模型（`runtimeLlm`）检查后正式发布。',
    },
    {
      id: 'overview',
      name: '全局总览',
      desc: '只读全局看板，点击任意模块即可高亮显示完整的上下游依赖链，切换查看时不会打断当前编辑位置；内置四项安全底线防误删保护、正式发布前预检查，以及默认收起的开发者调试视图（按 ⌘E 即可在常规视图与开发者调试视图之间切换）。',
    },
  ],
  safetyRules: [
    '本机执行引擎与隐私保护分档：左下角执行引擎面板统一管理本机已接入的智能体（Claude Code、Codex、Kimi Code、DeepSeek Harness）的执行与审阅分工及隐私档位；内网模式下数据不出内网，公网模式下自动拦截敏感列并替换为仿真测试数据；未检测到可用引擎时会给出安装与登录指引，工作台本身不保存任何 API Key。',
    '多模块自适应顶栏：1 个模块时直接显示名称徽章，2～4 个模块时横向平铺展示，5 个及以上自动收起为带上下游依赖提示的下拉菜单，避免顶栏拥挤换行。',
    '业务审阅只读保护：切换到业务人员或只读视角后，界面会彻底隐藏智能体列表、历史会话与所有规则修改入口，直接进入简洁的日常运行台处理业务，遇到异常可随时提交 `#RET` 退回记录。',
  ],
});

export function renderV1TriShellGuideAddendum() {
  const g = STUDIO_V1_TRI_SHELL_GUIDE;
  const out = [
    `## ${g.title}`,
    '',
    ...g.triViews.map(v => `- **${v.name}**：${v.desc}`),
    '',
    '### 安全与防误操作说明',
    '',
    ...g.safetyRules.map(r => `- ${r}`),
    '',
  ];
  return out.join('\n');
}
