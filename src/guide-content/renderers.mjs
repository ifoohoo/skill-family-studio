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
    '### 3. 零门槛开启：直接对智能体说一句话即可',
    '',
    m.conversationalStart.intro,
    '',
    '| 你的目的 | 对智能体说的一句话示例 |',
    '| --- | --- |',
    ...m.conversationalStart.samplePrompts.map(s => `| ${s.intent} | ${s.say} |`),
    '',
    ...m.conversationalStart.behindTheScenes.map(step => `- ${step}`),
    '',
    '### 4. 两种工作模式（由智能体自动适配或代配）',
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
    '## 分阶段核心操作速查表（准备篇至同事端）',
    '',
    '工作台以「左栏选项目与续聊会话、两行顶栏看阶段与健康灯、阶段①居中构想、阶段②至⑤主画布配合右侧常驻协作对话栏（窄屏切换底部紧凑追问条与上拉抽屉）」组织主流程。操作每一步时，先看顶栏阶段状态与静默健康灯确认当前进度，再在主画布或右侧协作栏完成对话、核对与运行。',
    '',
    '| 所属阶段 | 操作步骤 | 先看哪里 | 完成后界面变化 | 操作方法与保存方式 |',
    '| --- | --- | --- | --- | --- |',
    ...STUDIO_FIVE_BEAT_MANUAL_STEPS.map(s =>
      `| ${s.chapterTitle} | **${s.title}**（${s.moduleLabel}） | ${s.lookAtRegion}；${s.whyLookHere} | ${s.expectedSignal} | ${s.actionSummary}；${s.persistenceNote} |`,
    ),
    '',
  );

  lines.push('## 按你的角色选一条操作路线', '');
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
    '## 状态流转图、三层双向互锁原理图与防呆速查',
    '',
    '### 1. 审阅五态流转图（自动感知与手动签收）',
    '',
    '```mermaid',
    'stateDiagram-v2',
    '  [*] --> pending: 初次进入',
    '  pending --> reviewing: 点「＋ 添加批注（自动转入审阅中）」',
    '  reviewing --> pending: 批注「标为已解决」/「删除」清空或点「重置待审」',
    '  pending --> approved: 点击「标为已通过」',
    '  reviewing --> approved: 点击「通过并审下一项 →」',
    '  reviewing --> changes_requested: 点「需修改」保存待改，或点「保存意见并由智能体修订」派发改稿',
    '  changes_requested --> reviewing: 智能体异步修订落盘后自动回流待确认',
    '  pending --> deferred: 点击「暂缓」',
    '```',
    '',
    '| 状态标识 | 触发与自动感知条件 | 业务含义 |',
    '| --- | --- | --- |',
    ...m.statusRules.map(r => `| **${r.badge}** (\`${r.code}\`) | ${r.trigger} | ${r.meaning} |`),
    '',
    '### 2. 高阶 ⇄ 详设 ⇄ 代码测试三层双向互锁图',
    '',
    '```mermaid',
    'flowchart LR',
    '  P["高阶规划仓<br/>(portfolio-allocations.json)"] <-->|"sourceDigest / targetDigest 双向校对"| S["子仓详细设计<br/>(upstream-bindings.json)"]',
    '  S <-->|"implements 代码锁 + verifies 验证锁"| C["真实源码与测试<br/>(traceability-version-lock.json)"]',
    '  C -->|"仅静态双锁齐备"| T["🔗 traceability_locked"]',
    '  T -->|"叠加实测通过收据"| V["✅ verified_satisfied"]',
    '```',
    '',
    '| 满足概况徽章 | 机器派生依据与业务含义 |',
    '| --- | --- |',
    ...m.alignmentGuide.satisfactionStates.map(s => `| **${s.badge}** (\`${s.code}\`) | ${s.meaning} |`),
    '',
    '| 告警徽章与错误码 | 识别到什么问题 | 推荐处理动作 |',
    '| --- | --- | --- |',
    ...m.alignmentGuide.driftChecks.map(d => `| **${d.badge}** (\`${d.code}\`) | ${d.meaning} | ${d.action} |`),
    '',
    '### 3. 常用操作防呆与快捷键速查',
    '',
    '| 快捷键 / 触发行为 | 精确结果与防呆保护 |',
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
    '<summary>附录：脚本自动化 CLI 与 `.studio-workspace.json` 配置参考（日常由智能体代劳，按需展开）</summary>',
    '',
    '```bash',
    '# 一键在本机系统应用目录安装跨平台桌面应用入口（加 --desktop-shortcut 同时在桌面生成快捷方式）',
    'npx skill-family-studio install-app --desktop-shortcut --json',
    '',
    '# 零参数启动工作台独立窗口（默认使用上次项目或 ~/SkillStudio/Projects）',
    'npx skill-family-studio app',
    '',
    '# 只读探测当前仓库角色（单仓 / 高阶仓 / 子技能项目）与推荐启动参数',
    'npx skill-family-studio inspect-setup --root /absolute/project/path --json',
    '',
    '# 按单仓或关联套组安全生成 .studio-workspace.json',
    'npx skill-family-studio init-workspace --root /absolute/project/path --mode related',
    '',
    '# 幂等守护启动或复用单端口控制台（若已有实例未收录当前仓，会自动隔离分配空闲端口）',
    'npx skill-family-studio ensure --root /absolute/project/path --port 57630',
    '',
    '# 离线导出设计态、双向对齐与运行态快照',
    'npx skill-family-studio snapshot --root /absolute/project/path',
    '',
    '# 核验本地 Node.js 版本、离线前端资产与仓库发现状态',
    'npx skill-family-studio doctor --root /absolute/project/path',
    '```',
    '',
    '声明式多仓配置 `.studio-workspace.json` 示例（可放在高阶规划仓根目录，或等价写入 `artifact-graph.config.yaml` 顶层 `studio` 节）：',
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
      desc: '面向业务同事的纯净开箱台面：支持成组单据左右联动联审（单锚点定位、批内锁版与底价涂黑回流）、跨端口双口令持久小网页（独立安全预览窗、全表权限隔离、回退前下游依赖与增量导出双守卫）、部门流程会议终审定稿无损回传，以及多条 `#RET` 异常退回队列。',
    },
    {
      id: 'wizard',
      name: '规则向导',
      desc: '按五步把关构建可复用能力：1. 用 `@真实文件` 隔离试做与零字节选表防泄密（公网敏感列启用仿真替身数字）→ 2. 通过 `grill-me` 动态单题追问收敛四维体检条 → 3. 人话拍板并锁定手改红线数值（`lockedUserEdits`）→ 4. 单源 `eval-vault` 无小抄人工盲测与纠偏 → 5. 三真值门禁与 `runtimeLlm` 校验通过后正式发布。',
    },
    {
      id: 'overview',
      name: '全局总览',
      desc: '只读组合看板与正逆向依赖传递闭包高亮，浏览模块不影响当前编辑游标；内置四维底线防误删守卫、正式发布门禁预检以及默认折叠的工程详情视图（⌘E 切换标准主线与专业工程全景面板）。',
    },
  ],
  safetyRules: [
    '本机执行引擎与隐私档位识别：左下角执行引擎面板统一管理本机受支持智能体（Claude Code、Codex、Kimi Code、DeepSeek Harness）的主审分工与隐私档位，内网模式数据不出内网，公网模式自动拦截敏感列改用仿真替身数字，无可用引擎时提供安装与登录引导，工作台不托管 API Key。',
    '多模块自适应布局：1 个模块单徽标、2～4 个模块横向平铺、5 个及以上自动收折为带依赖箭头预览的下拉选择器，避免顶栏拥挤换行。',
    '双角色只读消费保护：业务同事或只读锁定消费视角物理隔离研发元素，隐藏多智能体池、会话列表与全部规则修改控件，直接进入纯净运行台干活并提交 `#RET` 退回样本。',
  ],
});

export function renderV1TriShellGuideAddendum() {
  const g = STUDIO_V1_TRI_SHELL_GUIDE;
  const out = [
    `## ${g.title}`,
    '',
    ...g.triViews.map(v => `- **${v.name}**：${v.desc}`),
    '',
    '### 安全与防呆守则',
    '',
    ...g.safetyRules.map(r => `- ${r}`),
    '',
  ];
  return out.join('\n');
}
