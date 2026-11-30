# Skill Family Studio

> **在线文档站（快速上手、图文动线与命令参考）**：[https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/)

`skill-family-studio` 是面向 AI 技能族与多仓研发项目的本地离线可视化控制台。它在同一个本机回环端口（默认 `127.0.0.1:57630`）里把原本分散在终端和文件夹里的四件事放进同一块屏幕：

- **🚀 新手专注向导（`⌘E`）与环境胶囊（`⌘,`）**：从日常工作试做对话起步，一键提炼步骤流，在四格透明进度剧场完成硬检与独立审阅交叉复核、人话拍板和沙箱实跑对比，随时通过顶栏环境胶囊热切换项目、可用智能体引擎和读写模式；
- **🚀 引导向导与执行抽屉**：通过对话/SOP 草稿逆推、2 问式项目画像选型与有序整改队列零门槛起步，在右滑执行抽屉实时流式运行白名单校验并追踪子需求切片看板；
- **📝 审阅与对齐**：先看需求拆分去向与代码测试锁有没有漂移，再按“用户故事 → 需求 → 场景 → 架构设计”的推荐顺序逐篇阅读、批注并导出验收单；
- **🕸️ 制品图谱**：在 `1440px`～`3440px` 宽屏上自动折行展示制品依赖图与沙箱隔离的 Archify 业务逻辑图，点击节点直接在右侧联动正文；
- **🧭 全周期协同与 ✨ 模板新建**：可视化编辑多会话编排蓝图（自动检查防自审与人工确认门禁），并通过图形向导调用官方脚手架一键创建合规新项目；
- **⚡ 运行监控与 🧪 最小样例试跑**：双栏查看长程任务推进树、跨宿主（Antigravity / Claude Code / Codex）智能体会话编队，以及在禁网临时沙箱里试跑最小任务样例并核验反伪造记录。

## 安装与本地写入边界

```bash
npm install -g skill-family-studio
```

<!-- release-skill:external-write-boundary -->
`skill-family-studio` 全程离线运行在本机回环地址（默认 `127.0.0.1:57630`），不会连接外部网络，也不会修改任何远端仓库。`inspect-setup`、`doctor`、`snapshot` 以及 `--readonly` 预览模式均为纯只读检查；常规审阅批注、运行源挂载与沙箱试跑记录保存在启动根目录 `.skill-family-studio` 下。仅当你执行 `init-workspace` 生成工作区边界配置、在向导中确认创建新项目，或在「🚀 引导向导」与「⚡ 执行抽屉」勾选人工确认（`hitlConfirmed: true`）并校验一次性 `csrfToken` 后，才按白名单受控写入目标仓 `artifacts` 业务草稿、`artifact-profiles/project.yaml`、`artifact-graph.config.yaml` 或刷新 `artifacts/traceability-version-lock.json`（严禁触碰 `artifacts/reviews`）。

## 三十秒零记忆启动与一键桌面装机（推荐：直接对 AI 助手说一句话）

安装技能包后，**不需要背任何命令行参数**。你可以直接对 Codex、Claude Code、Kimi Code 或 Antigravity 说：

> “帮我安装 Skill Family Studio 桌面应用” / “打开工作台，带我看下这个项目的设计” / “帮我核对需求进展和代码锁对齐” / “看看长任务推进树和派出去的子会话”

或者在终端执行一次跨平台桌面装机命令，在 macOS / Windows / Linux 生成零隔离弹窗的独立桌面应用入口（默认托管 `~/SkillStudio/Projects` 工作区）：

```bash
npx skill-family-studio install-app
```

双击应用图标即可零参数直达「新手专注模式」，也可随时按 `⌘E` 切换为「架构师全景模式」，或按 `⌘,` 呼出环境胶囊切换目录与引擎。在现有项目目录内唤起智能体时，智能体会按以下顺序自动代劳：
1. 先静默运行 `inspect-setup` 只读探针识别当前目录角色：如果是没有上下游绑定的**独立单仓**，默认加上 `--scan-roots none` 只聚焦当前仓库，不把父目录里无关项目塞进列表；
2. 如果检测到当前仓库关联了上下游仓库，或处于多仓父目录且尚未配置 `.studio-workspace.json`，只用大白话问你一道**三选一**（只看本仓 / 自动纳入关联上下游仓 / 指定扫描目录）；
3. 按你的选择生成配置（如需）、复用已收录同一项目的本地端口或自动分配新空闲端口，最后直接给出可点击链接和清晰的固定查看顺序。

## 六项核心能力

1. **单仓纯净聚焦与多仓跨仓互跳**：单仓零配置即开。多仓套组通过 `.studio-workspace.json` 声明扫描范围与分组标签，支持运行期点击「＋ 添加本地项目」或「✎ 说明与来源」补充项目说明，并在高阶需求与下游实现之间一键互跳。
2. **中文标题优先与表头统一说明**：所有表格、目录树、任务清单和会话卡片都把中文标题与正文首句摘要放在最显眼位置，编号与路径退居辅助位置。列口径与状态规则统一收拢在表头 `ⓘ` 气泡中，正文不再重复堆叠图例。
3. **故事优先目录树与草稿自动保全**：审阅左栏按用户故事、生命周期讲解、需求总纲、场景剧本、架构设计与机器数据契约（自动跳过）分组折叠，支持关键词穿透搜索。未提交的批注和备注跨篇切换会自动暂存为「📝 草稿」，签收操作支持 5 秒撤销。
4. **双栏任务推进树与跨宿主会话编队**：「🌳 任务推进树」左列筛选活跃与历史执行计划，右列展开多级任务进度。「🛰️ 智能体会话编队」按宿主筛选 Antigravity、Claude Code、Codex 与沙箱会话，联动展示拓扑、泳道与脱敏事件。平时看到「🩺 异常排障 (🟢 无卡死)」即可放心跳过底层锁检查。
5. **全周期协同矩阵与多会话编排蓝图画布（`./blueprint-canvas`）**：实时探查仓库里程碑与锁状态，提供受限枚举的多会话编排蓝图画布。编辑时即时校验节点连通性、认知独立复核（防自审）与外部写操作人工确认门禁（HITL），并导出 `blueprintRef` 摘要。
6. **图形化模板建项向导（`./template-wizard`）与最小样例沙箱试跑**：点击顶栏「✨ 模板新建」可选择起步蓝图与许可画像，先零写入预演拟写文件清单与 `planDigest`，确认后在空目录创建项目并自动挂载。切换到「⚡ 运行监控 → 🧪 最小样例试跑」，可在禁网临时沙箱运行样例输入，同屏核对写集差分、退出码与 `SessionTraceBundle` 反伪造对账结论。

## 环境要求

- Node.js `>=22.22.2 <23`

<details>
<summary>高级与手动 CLI 命令参考（日常交由 AI 助手代劳即可，按需展开）</summary>

<!-- release-skill:safe-first-command -->
```bash
# 安全首选命令：只读查看命令说明与环境健康状态（零写入）
npx skill-family-studio --help
npx skill-family-studio doctor --root /absolute/project/path --scan-roots none

# 只读探测当前目录角色与推荐启动参数（输出结构化 JSON）
npx skill-family-studio inspect-setup --root /absolute/project/path --json

# 按单仓或关联上下游模式安全生成 .studio-workspace.json（支持 single | related | custom）
npx skill-family-studio init-workspace --root /absolute/project/path --mode single

# 单仓纯净聚焦守护启动（仅加载当前项目）
npx skill-family-studio ensure --root /absolute/project/path --port 57630 --scan-roots none

# 按项目 .studio-workspace.json 声明启动多仓套组控制台
npx skill-family-studio ensure --root /absolute/project/path --port 57630

# 前台启动并默认打开指定页签（workbench | guide | lifecycle | review | graph | runtime）
npx skill-family-studio serve --root /absolute/project/path --port 57630 --scan-roots none --tab guide

# 跨平台桌面快捷应用安装、状态诊断、零参数启动与卸载
npx skill-family-studio install-app
npx skill-family-studio status-app --json
npx skill-family-studio app
npx skill-family-studio uninstall-app

# 离线导出设计态图谱、双向对齐、审阅汇总与运行态 JSON 快照
npx skill-family-studio snapshot --root /absolute/project/path --scan-roots none --json
```

</details>

## 多宿主技能接入说明

包内包含经官方构建器核验的 `skills/skill-family-studio/SKILL.md` 及多宿主插件清单：

- **Codex / Kimi Code / Qoder / CodeBuddy**：自动映射至 `.agents/skills/skill-family-studio/SKILL.md` 及对应 `.*-plugin/plugin.json`；
- **Claude Code**：映射至 `.claude/skills/skill-family-studio/SKILL.md` 与 `.claude-plugin/plugin.json`；
- **Google Antigravity**：提供符合官方白名单的根级 `plugin.json`，支持挂载至项目 `.agents/skills`、`.agent/skills` 或 `~/.gemini/config/{skills,plugins}`。

完整逐页引导、角色操作路线与在线演示说明请参阅在线文档站 [https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/) 或随包附带的 [USER-GUIDE.md](USER-GUIDE.md)。

## 常见故障处理

- **启动或环境自检失败**：先运行 `npx skill-family-studio doctor --root . --scan-roots none --json`，核对当前 `node` 版本是否处于 `>=22.22.2 <23` 区间。
- **默认端口被其他项目占用**：运行 `npx skill-family-studio ensure --root . --port 0 --scan-roots none`，自动分配空闲回环端口并仅聚焦当前仓库。

## 开源许可与署名

作者：广州市风荷科技有限公司。Licensed under Apache-2.0（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）。
