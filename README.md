# Skill Family Studio

> **在线文档站（五阶段实操、双角色架构、命令与排障手册）**：[https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/)

`skill-family-studio` 是面向 AI 技能族与业务规则研发的**本地离线跨智能体工程编排台**。它不充当模型提供方，也不托管或保存你的外部 API Key，而是在单一本机回环端口（默认 `127.0.0.1:57630`）里直接调度本机已安装并登录的受支持命令行智能体（Claude Code、Codex、Kimi Code、DeepSeek Harness），把构想澄清、设计审阅、编码实现、盲测验收与安全交付收进同一块屏幕：

- **① 构想与对话**：支持 `@真实文件` 挂载与零字节选表防泄密（敏感列自动提供假数字替身），用 `grill-me` 动态单题追问与只读四维体检条取代繁琐静态表单，人话拍板卡自动锁定关键红线数值，左栏维护全部可续聊 Studio 会话；
- **② 方案设计（需求清单 + 制品图谱）**：Artifact Graph 默认折叠工程目录树、固定坐标宽屏折行依赖图与沙箱隔离 Archify 业务逻辑图；需求与设计列表全量可点开，审阅正文点击「需修改」即原地异步拉起智能体改稿、内联呈现结构化 Diff 并支持 CAS 原子放弃回滚；
- **③ 开发与任务**：按仓（`rootDigest`）维护全写者短租约排队防踩踏（跨仓并发、进程退出即释锁），支持流式观战、Token 计数、安全中止与权限授权续跑、换宿主带摘要分叉与异构独立审阅，以及外部 IDE 只读会话编队监控；
- **④ 测试与盲测**：点开测试用例直接分析补修，一键运行冒烟/全量测试或最小样例隔离沙箱试跑；内置单源 `eval-vault` 无小抄人工盲测，与审阅零未决、本机实测通过及 `pending_confirm` 清零组成三真值发布门禁；
- **⑤ 试用与发布与同事纯净运行台**：`v1` 线上正式版稳跑、`v2` 固定路径隔离草稿演进，强制声明 `runtimeLlm` 运行期依赖并支持白名单净室 `.skillpack` 离线分享；业务同事视角物理隔离为纯净只读运行台，支持签字放行与多条 `#RET` 异常退回队列闭环。

## 安装与本地写入边界

运行环境要求 Node.js `>=22.22.2 <23`：

```bash
npm install -g skill-family-studio
skill-family-studio install-app --json
```

<!-- release-skill:external-write-boundary -->
`skill-family-studio` 常规启动、审阅、图谱、盲测与分析全程离线运行在本机回环地址（默认 `127.0.0.1:57630`），不会静默连接外部网络，也不会修改任何远端仓库或宿主目录。`inspect-setup`、`doctor`、`snapshot`、`status-app` 以及 `--readonly` 预览模式均为纯只读检查；所有审阅批注、四维澄清状态、盲测库、运行态会话与沙箱试跑记录均保存在仓外目录 `~/.skill-family-studio/runtime/<rootDigest>/`，保证受审仓库 Git 工作区零污渍。仅当你主动执行 `install-app` 生成桌面入口、`init-workspace` 生成多仓边界配置、在界面点击「一键安装缺失组件」并在确认条核对清单后点击「确认并开始安装」（`hitlConfirmed: true` + 一次性 `csrfToken`）按固定官方白名单联网安装缺失智能体或工作流扩展，或经人工确认派发修订与模板建项时，才按白名单受控写入目标位置（严禁触碰受护只读原制度文件或未授权派生锁）。

## 三十秒零记忆启动与一键桌面装机

安装桌面应用入口（`skill-family-studio install-app --json`）后，双击桌面图标即可直达工作台：首次启动会自动完成本地 CLI 与必装扩展两步体检、提供受控一键安装缺失组件，并展开 **6 站全主线互动新手引导**（按 `Cmd / Ctrl + E` 可随时在标准五步主线与专业工程全景之间无损切换，按 `Cmd / Ctrl + ,` 呼出多 CLI 池与环境面板）。

在已有项目目录内，也可以直接对你的编程助手（Antigravity、Claude Code、Codex、Kimi Code 或 DeepSeek Harness）说一句话：

> “打开工作台，带我看下这个项目的设计和需求代码锁对齐情况。” / “看看长任务推进树和外部 IDE 会话编队。” / “帮我安装 Skill Family Studio 桌面应用。”

助手会自动完成静默只读探测（`inspect-setup`）、单仓纯净聚焦（`--scan-roots none`）或按需确认多仓范围、复用或隔离端口（`ensure`），并直接返回可点击链接。

<details>
<summary>高级与手动 CLI 命令参考（日常双击桌面入口或交由智能体代劳即可，按需展开）</summary>

<!-- release-skill:safe-first-command -->
```bash
# 安全首选命令：只读查看命令说明与环境健康状态（零写入）
npx skill-family-studio --help
npx skill-family-studio doctor --root /absolute/project/path --scan-roots none --json

# 只读探测当前目录角色与推荐启动参数
npx skill-family-studio inspect-setup --root /absolute/project/path --json

# 跨平台桌面快捷应用安装、状态诊断、零参数启动与安全卸载（不删除项目文件）
skill-family-studio install-app --json
skill-family-studio status-app --json
skill-family-studio app
skill-family-studio uninstall-app --json

# 单仓纯净聚焦守护启动 / 按 .studio-workspace.json 启动多仓套组
skill-family-studio ensure --root /absolute/project/path --port 57630 --scan-roots none
skill-family-studio ensure --root /absolute/project/path --port 57630

# 接管外部宿主会话（Antigravity / Claude Code / Codex / Kimi Code / WorkBuddy / Qoder）
skill-family-studio handoff --root /absolute/project/path --from-host auto

# 离线导出设计态图谱、双向对齐、审阅汇总与运行态 JSON 快照
skill-family-studio snapshot --root /absolute/project/path --scan-roots none --json
```

</details>

## 多宿主技能接入说明

包内包含经官方构建器核验的 `skills/skill-family-studio/SKILL.md` 及多宿主插件清单：

- **Codex / Kimi Code / Qoder / CodeBuddy**：自动映射至 `.agents/skills/skill-family-studio/SKILL.md` 及对应 `.*-plugin/plugin.json`；
- **Claude Code**：映射至 `.claude/skills/skill-family-studio/SKILL.md` 与 `.claude-plugin/plugin.json`；
- **Google Antigravity**：提供符合官方白名单的根级 `plugin.json`，支持挂载至 `~/.gemini/config/plugins/skill-family-studio/` 或项目 `.agents/skills`。

完整五阶段实操指南、双角色隔离架构与 CLI 参数表请参阅在线文档站 [https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/)。

## 常见故障排查

如果启动、派单或盲测校验失败，按以下顺序定位故障：

1. **环境与版本体检**：先运行只读命令 `npx skill-family-studio doctor --root /absolute/project/path --scan-roots none --json`，确认 Node.js 处于 `>=22.22.2 <23` 且本机 CLI 可发现；
2. **端口占用或跨项目复用**：使用 `ensure --port 57630` 启动时，若端口已被其他项目占用，改用独立端口或查看 `status-app --json`；
3. **派单租约锁或权限中断**：单仓同一时间仅允许一个写者会话，若上次运行异常退出导致提示写锁或权限阻塞，可在工作台安全中止并授权续跑；更多故障排查步骤见 [在线排障手册](https://ifoohoo.github.io/skill-family-studio-site/troubleshooting.html)。

## 开源许可与署名

作者：广州市风荷科技有限公司。Licensed under Apache-2.0（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）。
