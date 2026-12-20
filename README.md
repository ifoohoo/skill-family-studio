# Skill Family Studio

> **在线文档站（真实界面、五阶段实操、命令与排障手册）**：[https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/)

`skill-family-studio` 是运行在本机单端口回环地址（默认 `127.0.0.1:57630`）的**跨智能体工作台**。它不充当模型提供方，也不托管或保存你的 API Key，而是调度你电脑上已经登录好的命令行智能体（Claude Code、Codex、Kimi Code、DeepSeek Harness）连接对应的云端或企业内网模型服务，帮你稳妥做出三类可交付成果：

- **业务规则与审单助手**（例如差旅报销核对、发票拦截、合同红线抽查）；
- **部门内网小网页**（例如填表汇总站、审批台账页，通过本地守护进程在局域网共享）；
- **跨宿主 AI 技能与流程规范包**（面向研发或流程团队的标准化技能工程与评审包）。

整套工作流收进现代三栏协作界面（左栏切换项目与可续聊会话，顶栏「更多」菜单收拢主题切换与操作手册，阶段①居中宽幅对话，阶段②～⑤右侧常驻协作对话栏，窄屏自动折叠抽屉，同事只读视图隐藏协作栏；按 `Cmd / Ctrl + E` 可与开发者专业全景无损切换）：

- **① 构想与对话**：支持 `@` 挂载真实文件与高敏表格假数字脱敏（不勾不读），单题追问生成红线拍板卡，左栏持久化保存可续聊会话；
- **② 方案设计**：查看需求清单与制品图谱，写好批注点击「保存意见并由智能体修订」原地异步改稿并内联对比 Diff（点击「需修改」仅保存退回状态）；
- **③ 开发与任务**：同一仓库按写锁排队防踩踏、不同仓库并行推进，支持四家 CLI 双向持久会话（旧版自动降级 `--resume`）、全站 5 类 SSE 断线续连、中断结算、换宿主带摘要分叉，以及外部 IDE 只读会话监控；
- **④ 测试与盲测**：一键运行冒烟/全量测试或最小样例沙箱试跑，内置单源 `eval-vault` 无小抄人工盲测（严格定标「放行 / 拦下」），与审阅零未决、实测签名一致及待确认清零组成发布门禁；
- **⑤ 试用与发布与同事纯净运行台**：`v1` 线上正式版稳跑、`v2` 隔离草稿演进，导出 `.skillpack` 净室分享包时强制声明运行期是否依赖大模型（`runtimeLlm`），业务同事在只读运行台直接试用、签字放行或提交 `#RET` 异常退回单。

## 安装与本地写入边界

运行环境要求 Node.js `>=22.22.2 <23`：

```bash
npm install -g skill-family-studio
skill-family-studio install-app --desktop-shortcut
```

<!-- release-skill:external-write-boundary -->
`skill-family-studio` 控制台本体与静态文件存储运行在本机回环地址（`127.0.0.1:57630`），不会静默篡改目标代码或推送远端仓库；智能体对话与改稿推理经由你本机已登录 CLI 连接对应模型服务（支持企业内网私密模型端点）：

- **只读与消费端边界**：`inspect-setup`、`doctor`、`snapshot`、`status-app` 全程零写入；`--readonly` 同事预览模式严禁修改源码、规则与需求文档，仅允许将同事验收签字与 `#RET` 退回队列写入仓外 `ui-state.json`；
- **仓外隔离存储**：常规审阅批注、澄清状态、盲测题库、正式版指针与草稿工作树均保存在 `~/.skill-family-studio/runtime/<rootDigest>/`，常规浏览与审阅不改动受审仓库 Git 工作区；
- **明确触发的受控写入**：仅当你主动执行 `install-app` 安装应用入口（加 `--desktop-shortcut` 同步建桌面图标）、`init-workspace` 生成多仓边界配置、在工作台核对清单并点击「确认并开始安装」拉取白名单组件（CLI 一键安装目前支持 Claude Code 与 Codex）、在「④ 测试与盲测」运行最小样例沙箱试跑（收据写入项目内 `.skill-family-studio/{trials,traces,stb-state}/`，建议加入 `.gitignore`），或经你确认发起修订与建项时，才按授权边界写入目标位置。

## 30 秒上手与命令行参考

运行 `skill-family-studio install-app --desktop-shortcut` 后双击桌面图标即可直达工作台（不加 `--desktop-shortcut` 时默认安装在系统应用目录，也可以随时运行 `skill-family-studio app` 启动）。首次使用前请确保至少一个受支持的 CLI 已在终端完成官方登录。

<details>
<summary>常用手动 CLI 命令参考（按需展开）</summary>

<!-- release-skill:safe-first-command -->
```bash
# 安全首选命令：只读查看帮助与环境健康状态（零写入）
npx skill-family-studio --help
npx skill-family-studio doctor --root /absolute/project/path --scan-roots none

# 只读探测当前目录角色与推荐启动参数
npx skill-family-studio inspect-setup --root /absolute/project/path

# 安装、诊断、启动与卸载本机应用入口（不删除项目文件）
skill-family-studio install-app --desktop-shortcut
skill-family-studio status-app
skill-family-studio app
skill-family-studio uninstall-app

# 单仓纯净聚焦启动 / 只读同事视角预览
skill-family-studio ensure --root /absolute/project/path --port 57630 --scan-roots none
skill-family-studio ensure --root /absolute/project/path --port 57630 --scan-roots none --readonly

# 接管外部宿主会话（Antigravity / Claude Code / Codex / Kimi Code / WorkBuddy / Qoder）
skill-family-studio handoff --root /absolute/project/path --from-host auto

# 离线导出图谱、双向对齐与审阅汇总 JSON 快照
skill-family-studio snapshot --root /absolute/project/path --scan-roots none

# 只读检查治理门禁、查看守卫状态与列出受控执行事务
skill-family-studio check-gates --root /absolute/project/path --json
skill-family-studio guard status --root /absolute/project/path
skill-family-studio txn list --root /absolute/project/path
```

</details>

## 多宿主技能接入说明

包内包含经核验的 `skills/skill-family-studio/SKILL.md` 及多宿主插件清单（通过 `npm root -g` 可定位全局安装目录）：

- **Codex / Kimi Code / Qoder / CodeBuddy**：识别 `.agents/skills/skill-family-studio/SKILL.md` 及对应 `.*-plugin/plugin.json`；
- **Claude Code**：识别 `.claude/skills/skill-family-studio/SKILL.md` 与 `.claude-plugin/plugin.json`；
- **Google Antigravity**：提供根级 `plugin.json`，可挂入 `~/.gemini/config/plugins/skill-family-studio/`。

完整五阶段实操指南、真实界面示例、CLI 退出码/环境变量与排障手册请参阅在线文档站 [https://ifoohoo.github.io/skill-family-studio-site/](https://ifoohoo.github.io/skill-family-studio-site/)。

## 常见故障排查

如果启动、派单或发布校验失败，按以下顺序排查故障：

1. **环境与版本体检**：先运行 `npx skill-family-studio doctor --root /absolute/project/path --scan-roots none`，确认 Node.js 处于 `>=22.22.2 <23` 且至少一个 CLI 已在终端完成官方登录；
2. **端口占用或跨项目复用**：使用 `ensure --port 57630 --scan-roots none` 时若端口已被其他项目占用，改用新端口（如 `--port 57631`）；
3. **发布按钮锁死或导出报错**：依次核对审阅零未决（含 `#RET`）、冒烟/全量实测通过（非单脚本运行）、无小抄盲测全命中与 `pending_confirm` 清零；导出 `.skillpack` 返回 `422` 时请确认已声明 `runtimeLlm`；
4. **长任务停滞或页面异常恢复**：先在实时日志中确认空闲心跳状态并按需点「安全中止」；若工作台页面本身无法加载，直接访问 `http://127.0.0.1:57630/__rescue` 独立恢复页，或在人类原生终端执行 `skill-family-studio txn list` / `skill-family-studio txn rollback` 按内容摘要安全回滚；更多故障排查见 [在线排障手册](https://ifoohoo.github.io/skill-family-studio-site/troubleshooting.html)。

## 开源许可与署名

作者：广州市风荷科技有限公司。Licensed under Apache-2.0（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）。
