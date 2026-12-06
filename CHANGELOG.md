# Changelog

## 0.8.1

- 新增 **跨平台一键桌面装机与零参数启动器**（`install-app` / `status-app` / `uninstall-app` / `app`）：macOS 本机直接生成无 Gatekeeper 隔离属性的 `Skill Family Studio.app`（支持 `swiftc` 原生 `WKWebView` 独立窗口与自动寻址 Node 22），Windows 与 Linux 分别生成独立无黑框启动器与 XDG 桌面入口，默认托管工作区与偏好配置文件。
- 上线顶栏 **「环境胶囊（`⌘,`）」** 与 **「新手专注模式 ↔ 架构师全景模式（`⌘E`）」** 双模壳层：支持运行期热切换当前项目目录、扫描范围、可用智能体引擎（Claude Code / Codex / DeepSeek Harness / Kimi Code）与读写模式锁；未初始化或托管新建项目默认进入单主线 5 步专注向导，隐藏内部编号、YAML 与手动 `sha256` 复选框。
- 上线 **页内多轮探索对话、四格透明进度剧场与人话拍板卡**：串联多轮试做、提炼步骤流、受管 Worker + 确定性硬检 + 物理只读独立 Reviewer 自动双检返工（最多 2 轮）、人话边界拍板卡、隔离沙箱实跑对比与一键挂载启用。

## 0.5.0

- 上线 **「🚀 零经验引导向导（单窗闭环）」**（`--tab workbench`），统一承载「① 对话/SOP 草稿逆推」「② 问答式项目画像选型（基于 `artifact-graph@1.3.0` Profile Pack）」与「③ 存量仓库体检与有序整改队列」三大入口。
- 新增右滑 **「⚡ 工序执行与首轮双检抽屉」**（`POST /api/studio/execution/run` + `GET /api/studio/execution/stream`），基于 `skill-family-execution-driver` 流式回调实时输出白名单工序终端日志、确定性校验结果与独立只读审阅 SHA-256 对账状态。
- 新增 **「🧩 子需求切片 × 全周期工序看板」** 与 `artifact-graph@1.3.0` 语义变更分流（`triageRepositoryChanges`），自动识别纯润色免重审一键刷锁与实质语义待增量同步切片。
- 修复横展矩阵探针：外环消费仓直接核验 `sft-runs.json` 实测收据；混合 Web 工程同时识别 `artifacts/e2e` 与 `artifacts/tests/e2e`。

## 0.4.1

- 上线零背景外部用户在线文档站（`https://ifoohoo.github.io/skill-family-studio-site/`），同步重做公开说明、操作手册与控制台技能的中文表达。补齐 `0.4.x` 模板新建与最小样例试跑引导。
- 修复跨分类目录绑定上下游仓库时 `inspect-setup` 的 `recommendedScanRoots` 与 `recommendedCommand` 推导，自动纳入关联上下游所在父目录而非固定回退 `..`。
- 对齐 CLI `--help`、`parseStudioCliArgs` 返回值与在线文档站参数说明。

## 0.4.0

- 新增 Web 模板建项向导与子路径导出 `./template-wizard`。直接委托 `skill-family-engineering-kit@0.39.2` 官方脚手架与起步编排蓝图，支持零落盘写集预演、`planDigest` 摘要确认、空目标路径守卫与一键挂载接入。
- 新增隔离沙箱最小样例试跑台。在「⚡ 运行监控 → 🧪 最小样例试跑」支持选择内置预设或已发现仓库技能，在禁网临时沙箱运行样例输入，采集文件写集差分与退出码并封存 `SessionTraceBundle` 对账记录。

## 0.3.0

- 新增按需子路径 `./otel-compliance`。复用 `skill-family-harness-node@0.39.2` 状态哈希链与快照锚点，支持强监管模式下不少于 `180` 天的防篡改留存，提供密封轨迹验封转 OTLP JSON、SIEM NDJSON 审计导出、凭据脱敏与等保三级控制项映射。
- 新增按需子路径 `./collector-server`。内置 `solo / team / regulated` 三档画像与独立 `approvalMode` 开关，预留身份认证、密钥库与审计存储扩展插槽，支持多租户权限校验、配额守卫与脱敏回归用例导出；主入口保持零治理预加载。

## 0.2.2

- 升级对齐 `artifact-graph@1.2.3` 非代码资产 SHA-256 锁与 `skill-family-execution-driver@0.2.1` 多宿主采集驱动。
- 正式导出 `./blueprint-canvas`，提供受限枚举多会话编排蓝图画布、防自审与人工确认门禁检查及 `blueprintRef` 摘要计算。

## 0.2.1

- 单端口统一承载审阅与对齐、制品图谱、运行监控主页签与按需操作手册，支持零配置单仓与声明式多仓发现。
- 支持高阶规划仓跨仓双向对齐总览表、机器派生满足度（严格校对代码与测试双锁摘要）及跨仓一键互跳。
- 支持六组手风琴折叠目录树、摘要卡片、运行期零侵入接入本地项目与全局 `⌘K` 搜索。
- 支持双栏主从任务推进树、多宿主智能体会话编队脱敏解析、沙箱锁读秒排障以及同源沙箱与回环 CSRF 防护。
