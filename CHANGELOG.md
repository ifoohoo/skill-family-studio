# Changelog

## 0.12.1

- **全链路真实浏览器 E2E 回归体系扩容（新增 60 条 Chromium 端到端场景）**：围绕「从需求提出到交付闭环」新增 `E2E-STUDIO-REQ-TO-DELIVERY`（20 条）与 20 轮全生命周期专题 `E2E-STUDIO-LIFECYCLE-DEEP20`（40 条），覆盖双轨草稿晋升/丢弃、单需求多制品联动拆解、纯文档免测画像、CLI 画像与损坏自定义画像包纠偏、持久小网页导出、本机宿主同步、`.skillpack` 跨版本升级、日常运行台联审涂黑入库、部门流程会议包回传、只读交接单与可写切换、多仓隔离、切片看板语义分流、双标签页 SSE 协作、对话 `@` 引用与 `409` 高敏涂黑拦截、阶段④细粒度执行与中止防假绿、`web-usability.json` P0 体验门禁、悬空断链修复、需求放弃/旧设计废弃、CAS 事务 `409 ROLLBACK_SUPERSEDED` 保护及跨源/CSRF/路径穿越安全防御。
- **阶段②制品原位编辑与图谱真值修复（杜绝断链假绿与状态丢失）**：修复 `artifact-edit.mjs` 误将 `validateGraph()` 返回数组当作 `{ issues }` 读取导致保存断链误报「图谱校验通过」的真缺陷，补齐 Frontmatter 关系字段悬空引用检出（`findDanglingFrontmatterReferences`）与对称反转边校验；修复 `repo-inspector.mjs` 漏读 `design` 等节点 `nd.attrs?.status` 导致图谱节点状态恒为 `null` 的问题；修复单需求拆解漏列 `related_user_stories`、决策路径误建假目录 `D-/` 以及阶段②「刷新拆分看板」未传 `refresh=1` 命中旧缓存的问题。
- **交互韧性与并发防吞点击加固**：修复双轨草稿评估/放弃及需求状态切换在提示弹窗前未及时复位忙碌锁导致紧随点击被静默吞掉的问题，修复自发 SSE 刷新与按钮点击竞态、阶段⑤审阅门禁实时同步、损坏自定义画像包卡死无清空恢复入口（新增 `wb-custom-pack-clear-btn`）以及 `e2e_test` 下游新建与原位修订元数据保护。

## 0.12.0

- **多类型工程画像（方案 D）与显式画像切换（`REQ-STUDIO-027`）**：在「① 构想与对话」及顶栏支持按需切换三类项目画像——技能族工程（`skill-family`）、通用 Web / CLI 软件工程（`software-engineering:web` / `cli`）与项目内自定义画像包（`artifact-profiles/project.yaml`）；针对非技能族项目自动去除无关的专用技能误绑、开放 `decision` / `spec` / `scenario` / `design` / `e2e_test` 全链路起草与按需开关，并将阶段标签、准出门禁与交付面板自动适配为通用软件交付口径。
- **存量代码反推建链与双机测试收据闭环**：支持导入已有代码但尚未建立制品链的既有目录，在标准工作台一键扫描源码与测试入口、识别 Python / Node 多语言测试文件并反推生成初始需求与制品草案；针对“本机治理仓 + 远端工作站实跑”场景，支持安全导入并校验远端测试收据（防本机误跑 GPU/远端测试与防假绿摘要核验）。
- **阶段 ④ 三轨验证总控台固化与防假绿门禁**：将带前端界面技能族的「④ 测试与验证」操作条升级为「验证总控台（三轨视图）」，统一编排**轨道 1（功能与视觉回归实拍）**、**轨道 2（独立用户体验盲走查）**与**轨道 3（独立界面与无障碍复核）**；所有复核结论均绑定前端源码内容摘要与实拍截图 SHA-256 指纹并落盘仓外运行态目录，源码变动或含未清零 P0 / P1 时自动降级阻断，且在同事只读模式与非界面项目中严格零泄露。
- **全站工效优化、宽屏几何加固与实机 E2E 回归扩展**：修复未初始化项目图谱假绿状态、开发者总览非演示项目空态展示、手册切开发者视图 DOM 串台、`1440×900` 下 L1 画像确认栏 / L2 抽屉吸底按钮 / L3 图谱正文双滚不裁切以及原位编辑后的图谱即时缓存刷新；新增方案 D 五步闭环、三轨验证与异常韧性真实 Chromium 端到端回归套件。

## 0.11.0

- **阶段①与阶段②制品创作正门闭环（`REQ-STUDIO-026`）**：在阶段①流式探索中支持解析结构化制品草案并确认落盘，打通阶段②全类型下游制品直建、原位编辑与需求状态流转，在制品图谱标黄高亮孤立节点并提供直达拆解引导，同时为全链路子进程统一注入 `SKILL_FAMILY_STUDIO_SESSION=1` 身份标记以配合防绕过护栏；同步修复阶段③派生任务作用域异常、影响面流式提前收口与摘要比较运算符（`<=` / `>=`）被误剥离问题。
- **阶段④测试结果可读化与验收场景覆盖追踪（`REQ-STUDIO-025`）**：新增 Node TAP v13 增量解析器，将单脚本与套件试跑面板升级为默认人类可读结果摘要、失败置顶卡与按需展开原始日志折叠区；区分「验收场景覆盖追踪」与「端到端验收用例」，显式呈现 `S-01` 等场景编号徽章与关联脚本验证状态，消除切入闪跳、计时 1 秒漂移与试跑中计数回退。
- **全站真机体验缺陷与无障碍集中清零（`IDEA-0009` 至 `IDEA-0040`）**：修复 Markdown 首段摘要去重与嵌套有序列表序号重置、阶段②待审阅未清零前禁止提前标绿、逐篇审阅页签计数同步、执行抽屉刷新版本锁后的顶栏与存量体检队列即时刷新、事务卡片确认采纳终态更新、右栏收起态浮层避让（`right: 68px`）与 `aria-expanded` 同步、阶段⑤禁用主按钮锁标、窄栏防孤立括号换行、`--readonly` 审阅只读收折、SOP 角色抽取精度（`DEF-02`）、操作手册全文检索高亮与一键清空以及第 7 章状态流转 SVG 零重叠；执行驱动包同步升级至 `skill-family-execution-driver@0.3.1`。

## 0.10.0

- **多 CLI 原生双向 `stdin` 持续会话（B.2）**：在既有 `DeepSeek Harness`（ACP v1 over stdio）之外，为 **Kimi Code**（原生 `kimi acp`）、**Codex CLI**（原生 `codex app-server --stdio` JSON-RPC 2.0，支持 `thread/start` / `turn/start` / `turn/steer` / `turn/interrupt` 与交互式权限审批）与 **Claude Code**（`-p --input-format stream-json --output-format stream-json` 双向长流）新增常驻进程会话适配层，接入 `WorkspaceSessionRegistry` 4 路连接池与 15 分钟空闲回收；旧版 CLI 不支持双向协议时自动无缝降级回单轮 `--resume` 并上报 `transportMode`。
- **全站 5 类 SSE 流 `Last-Event-ID` 断点续连全覆盖**：将 `0.9.0` 仅覆盖对话流的断点续连扩展至全部 5 类实时流（`/api/studio/explore/stream`、`/api/studio/tests/stream`、`/api/studio/pipeline/stream`、`/api/studio/execution/stream` 与全局 `/api/studio/events`），前后端均实现单调 `seq` 帧编号、断点重放与幂等去重。
- **公开文档站 4 组 10 页重构与 6 张工作态实机截图**：依据 6 人专家团终审蓝图保留原 8 页 URL 零死链，新增零术语《业务同事使用指南》与《实战演练：10 人差旅报销审单工具从 0 到交付》，替换全部 3 张冷启动空图并新增 3 张工作态真图，全面校准出网安全边界、SHA-256 完整性校验表述与跨文档一致口径。
- **修复构建与手册单一真源**：`scripts/build-public-package.mjs` 改为直接读取 `docs/public/CHANGELOG.md`（根治发版构建覆写日志问题）；同步修正 `guide-content.mjs` 与 `docs/USER-GUIDE.md`（「需修改」与「保存意见并由智能体修订」按钮语义分离、阶段名统一为「② 方案设计」、新增路线四业务同事指引）。
- **界面真机闭环、独立审阅收据投影与全仓模块化加固**：修复手册静态资源降级、运行模式切换门禁实时同步、即时提示浮层避让、搜索清空复位与离线 Mermaid 多行换行；在方案设计页双向呈现独立审阅收据，并将全仓核心服务端、前端 UI 与执行驱动拆分为有向无环小模块（≤800 行），同时引入切片看板生命周期缓存与预算守卫以消除高并发状态卡顿；执行驱动包同步升级至 `skill-family-execution-driver@0.3.0` 以提供流式/常驻多宿主 CLI 会话能力。

## 0.9.0

- **对话流 `Last-Event-ID` 断点续连与发送草稿防丢失**：服务端为对话流维护 500 帧环形缓冲与 `Last-Event-ID` 断点补发，前端新增 `createResilientEventSource` 退避重连与死循环熔断；标准五步与专注向导发送消息遇 HTTP 500、网络异常或 `409` 敏感拦截时完整保留输入草稿。
- **同机多标签页并发同步与草稿冲突保护**：新增 `createStudioTabSync`（`BroadcastChannel` + `localStorage` 兜底），自动同步其他标签页的审阅结论与界面状态；若当前页存在未保存草稿则拦截静默覆盖并明确提示。
- **离线图文操作手册维护流水线**：新增 `scripts/generate-visual-manual.mjs` 自动采集实机标注截图并产出仓外可查阅图文手册。

## 0.8.2

- 完成标准五步「① 构想与对话」至「⑤ 试用与发布」纯净壳层与开发者全景视图（`⌘E`）双模收口，落地 `sheet-guard` 选表零字节防泄密与算术勾稽仿真替身、`ui-packs-manager` 三大商用合规热插拔增强包、`webapp-supervisor` 部门内网小网页双口令分权与 `process-meeting-bridge` 流程会议包桥接。

## 0.6.0

- 新增跨平台一键桌面装机与零参数启动器（`install-app` / `status-app` / `uninstall-app` / `app`），支持 macOS 自签名 `.app`、Windows 与 Linux 独立启动器。
- 上线顶栏环境胶囊（`⌘,`）与双模切换（`⌘E`），串联页内多轮探索对话、`grill-me` 单题追问、人话拍板卡、隔离沙箱对比与一键挂载启用。

## 0.5.0

- 上线零经验引导向导（`--tab workbench`）、右滑工序执行与首轮双检抽屉（`POST /api/studio/execution/run` + `GET /api/studio/execution/stream`）及子需求切片全周期看板，集成 `artifact-graph` 语义变更分流（`triageRepositoryChanges`）。

## 0.4.1

- 上线零背景外部用户在线文档站（`https://ifoohoo.github.io/skill-family-studio-site/`），修复跨分类目录绑定上下游仓库时的 `recommendedScanRoots` 推导，对齐 CLI `--help` 与文档站参数说明。

## 0.4.0

- 新增 Web 模板建项向导（`./template-wizard`）与隔离沙箱最小样例试跑台，支持零落盘写集预演、`planDigest` 摘要确认与 `SessionTraceBundle` 对账封存。

## 0.3.0

- 新增按需子路径 `./otel-compliance` 与 `./collector-server` Node.js SDK 导出，主入口保持零治理预加载。

## 0.2.2

- 升级对齐 `artifact-graph@1.2.3` 非代码资产 SHA-256 锁与 `skill-family-execution-driver@0.2.1`，正式导出 `./blueprint-canvas`。

## 0.2.1

- 单端口统一承载审阅与对齐、制品图谱、运行监控与按需操作手册，支持零配置单仓与声明式多仓发现、跨仓双向对齐总览表、全局 `⌘K` 检索与回环安全防护。
