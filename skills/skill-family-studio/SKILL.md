---
name: skill-family-studio
description: 当用户说“打开工作台”“带我看设计”“帮我审阅需求或代码锁对齐”“新建技能族项目”“试跑最小样例”或“看看长任务进度和子会话编队”时使用。先静默探测目录角色与关联仓，按极简提问或零配置聚焦本仓拉起单端口本地控制台（Skill Family Studio），再给出清晰的查看路线。
---

# Skill Family Studio 控制台技能

本技能保持 AGY（Antigravity）与 DSH（DeepSeek Harness CLI）双宿主中立，同时适配 Codex、Claude Code、WorkBuddy、Qoder 与 Kimi Code。用户只需用自然语言提出“看设计、审需求、核对跨仓对齐、把外部宿主会话接到 Studio 核对台、用模板建新项目、试跑最小样例或看长任务与子会话编队”，由智能体代劳探测环境、按需配置并打开 `127.0.0.1:57630`（或自动隔离的空闲端口）控制台或侧边栏伴随视图。**严禁要求用户自己背命令行参数、猜测扫描目录或手写配置文件。**

## 一、适用场景与不做边界

- **适用场景**：引导新人零经验起步（页内探索对话试做、一键提炼步骤流草稿、受管自动双检与人话拍板卡、沙箱实跑对比验收、一键启用挂载）、跨六大编程宿主只读接力采集与四卡核对收编（`handoff`）、跨平台一键安装桌面应用入口（`install-app` / `status-app` / `uninstall-app` / `app`）、浏览制品依赖图与 Archify 业务逻辑图、审阅故事/需求/场景并核对跨仓代码锁、校验多会话编排蓝图、通过模板新建项目，以及观测长程任务推进树、智能体会话编队与隔离沙箱试跑。
- **不做边界**：
  - 默认浏览、体检与 `--readonly` 模式严格只读；不越权自动执行 `git commit`、`git push`、`git tag` 或远端包发布。
  - **跨宿主接力零侵入边界**：`handoff` 对目标项目工作区保持零写入，采集结果原子保存在用户主目录下的 `.skill-family-studio/runtime/<rootDigest>/handoffs/`；采集 WorkBuddy 会话时仅使用 Node 内置 `node:sqlite` 以 `readOnly: true` 原位只读查询，绝不拷贝 `.db`/`.wal`/`.shm` 文件或加写锁。仅当执行 `--open sidebar` 且检测到用户主目录下的 `.gemini/config` 或来源为 `antigravity` 时，才幂等写入用户主目录下的 `.gemini/config/sidecars/skill-family-studio-pane/sidecar.json`（均经路径越界与非软链校验）。
  - **桌面安装、受控一键装机与安全卸载边界**：`install-app` 仅在用户主目录应用入口、`SkillStudio/Projects` 及主目录 `.skill-family-studio` 偏好文件中初始化桌面壳与默认工作区；常规启动与浏览全程离线，绝不静默修改宿主配置；仅当用户在界面主动点击「一键安装缺失组件」并经确认条批准（`hitlConfirmed: true` + 一次性 `csrfToken`）后，才按硬编码官方白名单联网安装缺失的智能体 CLI、伴随命令或核心工作流扩展；`uninstall-app` 仅移除受管应用入口标记文件，绝不删除 `SkillStudio/Projects` 中的用户项目，也绝不删除已安装的工作流扩展。
  - **受控写入与隔离审阅边界**：常规审阅批注、项目说明覆写与运行监控挂载保存在主目录运行态或启动根目录 `.skill-family-studio` 下；仅在用户明确触发「🚀 引导向导」「✨ 专注创作向导」或「⚡ 执行抽屉」并经人工确认与一次性 `csrfToken` 校验后，才按白名单写入目标仓 `artifacts` 业务草稿、`artifact-profiles/project.yaml`、`artifact-graph.config.yaml` 或刷新 `artifacts/traceability-version-lock.json`；受管流水线中 Worker 严禁触碰 `artifacts/reviews` 目录，`.review.json` 仅在独立只读 Reviewer 通过后由服务端按磁盘真实字节 SHA-256 封签写入。

## 二、核心对象与输入输出契约

- **输入参数**：目标项目根目录绝对路径（`--root`）、可选扫描策略（`--scan-roots`）、默认打开页签（`--tab workbench|graph|review|lifecycle|runtime`），以及跨宿主接力参数（`--from-host auto|antigravity|claude-code|codex|workbuddy|qoder|kimi-code`，入口自动将短别名 `claude` / `kimi` 归一化为 `claude-code` / `kimi-code`；`--open sidebar|browser`；可选 `--session-id`）。
- **核心对象**：工作区目录与仓库记录（支持无配置空目录作为 `uninitialized` 待初始化主项目）、跨宿主接力核对包（`handoff-bundle@1`，含 `primaryVsDraftCard` / `sheetHealthAndSurrogateCard` / `deliveryAnchorsCard` / `redlineLocksCard` 与 `tasksSeed`）、制品图谱节点与版本锁状态、`artifact-profiles/project.yaml` 领域画像、受控白名单执行任务与 SSE 流式事件、独立审阅收据状态。
- **输出产物**：
  - `handoff --json` 输出规范 `sourceHost`、`handoffId`、`handoffStatus`（`pending_intake`）、`browserUrl`、`embedUrl`、`sidecarUrl`（`sidecar://skill-family-studio-pane/?embed=1&handoff=<handoffId>`）、一键胶囊 Markdown（`capsuleMarkdown`）、`sidecarConfigPath` 与完整 `handoffBundle`；
  - `install-app --json` / `status-app --json` 输出桌面入口路径、窗口后端、自动寻址到的 Node.js 22 路径与默认托管目录；
  - `inspect-setup --json` 输出目录角色、关联仓检测及推荐启动参数；
  - `ensure` / `app` 输出本地回环访问 URL、端口复用/隔离说明与命中项目标识；
  - 引导向导与受管双检流水线输出步骤流草稿、SSE 四格进度里程碑、无 YAML 人话拍板卡与沙箱实跑对比验收卡。

## 三、分步工序与脚本/子智能体分工

### 快捷工序：智能体代装桌面应用与零参数启动

当用户说“帮我安装桌面应用 / 把工作台装到电脑或启动台”时，先在满足 Node.js `>=22.22.2 <23` 的环境中运行：

```bash
npx skill-family-studio install-app --json
```

随后运行 `npx skill-family-studio status-app --json` 核验返回的应用入口（macOS 为 `Skill Family Studio.app` 且零 `com.apple.quarantine` 属性、Windows 为无黑框 `.vbs` 启动器与开始菜单入口、Linux 为标准 `.desktop` 图标入口）及 `installed: true`，并告知用户此后可直接双击图标或运行 `npx skill-family-studio app` 零参数直达主画布（右上角「环境胶囊」支持 `⌘,` 热切换目录与引擎，`⌘E` 支持在专注模式与全景工程台之间无损切换）。

### 快捷工序二：跨宿主自然语言接力（`handoff` `--open sidebar|browser`）

当用户在 Antigravity、Claude Code、Codex、WorkBuddy、Qoder 或 Kimi Code 中途希望将当前对话和工作区现场接入 Studio 核对并继续推进（如“把刚才在 Codex / Claude / WorkBuddy / Kimi 里做的接到 Studio”、“在侧边栏伴随面板打开”、“去浏览器核对交接四卡片”）时，保持唯一公开技能 `/skill-family-studio` 不拆分额外命令，直接运行：

```bash
npx skill-family-studio handoff --root <当前项目绝对路径> --from-host <auto|antigravity|claude-code|codex|workbuddy|qoder|kimi-code> --open <sidebar|browser> --json
```

- **别名与自动探测**：`--from-host` 自动将短别名 `claude` 归一化为 `claude-code`、`kimi` 归一化为 `kimi-code`；省略或传 `auto` 时按本地宿主痕迹只读探测。
- **双模式打开与一键胶囊**：
  - `--open sidebar`：当存在用户主目录下的 `.gemini/config` 或来源为 `antigravity` 时，安全幂等更新用户主目录下的 `.gemini/config/sidecars/skill-family-studio-pane/sidecar.json`（拉起 `serve-sidecar-proxy` 回环转发至活动 Studio 端口），在回复中同时提供 `[打开 Studio 伴随工作台](sidecar://skill-family-studio-pane/?embed=1&handoff=<handoffId>)` 与独立全屏直连链接 `embedUrl` / `browserUrl`。
  - `--open browser`：返回并拉起独立宽屏核对地址 `browserUrl`（`http://127.0.0.1:<port>/?handoff=<handoffId>`），展示“主干脚本 vs 历史草稿分拣”、“源表零 Token 探针与隐私替身”、“最新有效交付物锚点”和“自动提炼红线门禁锁”四卡核对台，确认收编前工作区零改动。

### 第 1 步：识别用户意图对应的默认页签

- 想零经验起步、逆推对话草稿、问答选型项目画像、按序体检整改或看切片看板 → `--tab workbench`
- 想看全盘架构、制品依赖连线或 Archify 业务逻辑图 → `--tab graph`
- 想审阅故事、需求、场景，或核对上下游拆分与代码锁漂移 → `--tab review`
- 想查看全周期里程碑、编辑多会话编排蓝图或通过模板新建项目 → `--tab lifecycle`
- 想盯长程任务推进树、多智能体会话编队、最小样例沙箱试跑或排障 → `--tab runtime`
- 仅泛指“打开工作台看看” → 默认选 `graph`（若探针识别为高阶规划仓或绑定了上游仓，选 `review`）

### 第 2 步：静默运行只读环境探针并选择启动策略

在满足项目 Node.js 版本约束（`>=22.22.2 <23`）的环境中运行：

```bash
npx skill-family-studio inspect-setup --root <当前项目绝对路径> --json
```

按返回的 JSON 字段分三种情况处理：

1. **独立单仓且未绑定上下游（`needsUserChoice === false` 且非多仓父目录）**：
   直接以单仓聚焦模式启动，避免把父目录无关项目混入切换列表：
   ```bash
   npx skill-family-studio ensure --root <当前项目绝对路径> --scan-roots none --tab <目标页签>
   ```
2. **已有 `.studio-workspace.json` 或用户本次已指明多仓范围**：
   直接按现有边界启动，无需重复提问：
   ```bash
   npx skill-family-studio ensure --root <当前项目绝对路径> --tab <目标页签>
   ```
3. **检测到关联上下游仓或多仓父目录，且尚无 `.studio-workspace.json`（`needsUserChoice === true`）**：
   只向用户提一道简短的中文三选一问题：
   > 检测到当前仓库关联了上下游（或同目录多个）仓库，希望怎么打开工作台？
   > 1. **只看当前这一个仓**（界面最清爽，不混入其他项目）
   > 2. **自动纳入关联的上下游仓**（可看需求对齐总览表并跨仓互跳，顺便帮你写好 `.studio-workspace.json`）
   > 3. **扫描我指定的业务域目录**（告诉我相对路径即可）

   - 用户选 `1` → 传 `--scan-roots none` 运行 `ensure`；
   - 用户选 `2` → 先运行 `npx skill-family-studio init-workspace --root <当前项目绝对路径> --mode related`，再运行 `ensure`；
   - 用户选 `3` → 先运行 `init-workspace --mode custom --scan-roots <dirs>`，再运行 `ensure`。

> `ensure` 会先核对目标端口的 `/api/studio/state` 是否已收录当前项目：已收录则带 `?repo=<id>` 直接复用；未收录则自动分配新空闲端口隔离启动，不会把别的项目误当成当前仓库。

### 第 3 步：向用户交付清晰的 3 步查看路线

服务就绪后，结合用户本次目标给出直接可点的 3 步指引（不要堆砌内部实现术语）：

```markdown
### Skill Family Studio 已就绪
- **点击打开**：`<实际返回的 URL>`（`<复用已有控制台 / 新建独立回环端口>`）
- **当前范围**：`<单仓聚焦 / 多仓套组（已纳入关联仓）>` / 当前选中 `<仓库名称>`

#### 推荐查看顺序
1. **先看核心视图**：`<明确指出当前打开的页签与首屏重点区域；如需接入其他本地目录或补充项目简介，可点左上角切换器里的「＋ 添加本地项目」或「✎ 说明与来源」>`
2. **按目标推进操作**：
   - 零经验起步时：在「🚀 引导向导」选择 SOP 草稿逆推、2 问画像选型或有序整改队列，点击「⚡ 打开工序执行抽屉」完成确认后查看 SSE 实时校验与首轮双检状态；
   - 审阅设计时：先在「📝 审阅与对齐」第 ① 步核对需求与代码锁状态，再点「下一步：开始逐篇审阅正文 →」，顺着左栏「① 用户故事 → ③ 需求总纲 → ④ 场景剧本 → ⑤ 架构设计」阅读或点「▶ 跳至下一项待审条目 →」；
   - 新建或编排时：点「✨ 模板新建」先零落盘预演文件清单与摘要再创建新仓，或在「🧭 全周期协同」画布校验多会话蓝图；
   - 盯任务或试跑时：在「⚡ 运行监控」查看「🌳 任务推进树」「🛰️ 智能体会话编队」或打开「🧪 最小样例试跑」在隔离沙箱验证样例输入（只要「🩺 异常排障」显示「🟢 无卡死」就无需点开）。
3. **收尾与导出**：`<写批注点「＋ 添加批注」（未提交内容会自动暂存为草稿），确认无误点「✓ 通过并审下一项 →」，最后在右上角「导出 ▾」一键复制或下载 Markdown 验收单>`
```

## 四、AI 首轮自审清单与完成判据

- **严格区分静态锁与实测收据**：对齐总览表区分「🔗 追溯双锁齐备 (`traceability_locked`)」与「✅ 已验证满足 (`verified_satisfied`)」；切换器与体检面板区分支撑仓与业务仓的底座版本提示；底层工程诊断统一调用 `skill-family-kit check <subaction>`。
- **纯离线回环、安全守卫与认知独立**：服务仅监听 `127.0.0.1`，所有写接口及执行流订阅接口校验同端口回环 `Origin` 与 `X-Studio-Request: 1`；执行驱动、建项向导及受控写接口额外校验一次性 CSRF 令牌与人工确认标记；内嵌 Archify 图采用 `sandbox="allow-scripts"` 同源隔离；独立审阅结果禁止由执行者自签。
- **交付判据**：控制台返回有效可点击 URL，目标 `--root` 正确落为主项目并高亮推荐视图；若用户未显式确认任何写入，受审仓库工作树保持零改动。

<!-- @requirement REQ-STUDIO-015 -->
<!-- @requirement REQ-STUDIO-017 -->
<!-- @feature STU002 -->
<!-- @feature STU003 -->
<!-- @feature STU004 -->
<!-- @feature STU005 -->
<!-- @feature STU006 -->
<!-- @feature STU008 -->
<!-- @feature STU009 -->
<!-- @feature STU010 -->
<!-- @feature STU018 -->
<!-- @feature STU020 -->
<!-- @scenario S-023 -->
<!-- @scenario S-025 -->
