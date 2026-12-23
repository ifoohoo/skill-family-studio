# Changelog

## [0.15.1] - 2026-12-23

- **修复 npm 独立安装包跨包导入导致的启动失败**：将视觉签收状态清单迁入 `ui-verify-contract/shared.mjs` 单一真源，修复 `ui-verify-contract/parse.mjs` 引用包外 `scripts/visual-signoff-states.mjs` 在独立安装环境中触发 `ERR_MODULE_NOT_FOUND` 的问题；工作区脚本改为复用包内同一份常量定义，并新增包内静态与动态相对导入封闭性回归门禁，防止后续再次逃逸到包外目录。

## 0.15.0

- **全站离线多语言架构与自然中文文案切换**：界面文案统一接入离线多语言体系，零外网依赖，服务端状态码与命名占位符完成结构化，面向普通用户的中文表述更自然清楚。
- **界面高熵压力验收闭环升级**：覆盖 39 个常规态与 12 个高熵极端变体，完成双主题五视口共 220 帧零违例验收；新增 7 条确定性几何、契约与无障碍探针，覆盖窄屏 44×44 与桌面 24×24 点击热区及嵌套滚动拦截，同时修复左栏分区布局、全站嵌套滚动、窄屏底部追问栏与双路径离线富文本防跨站脚本、防外链图片失效问题。
- **阶段四界面验证审批与不可变视觉基线签收**：新增界面验证审批与候选基线签收流程，并把审批记录防绕过保护内置到 Studio 自带的跨平台护栏中，普通用户开箱即用，无需手工配置脚本。
- **多轮实机体验修复与安全原位更新守卫**：修复表单单处反馈、审阅流程收敛与图谱无障碍名称一致性等问题，并补齐安全原位更新守卫。

## 0.14.2

- **对话态环境就绪卡自动折叠与消息流视觉分区（`IDEA-0089`）**：已有可用执行引擎且进入真实对话后，环境与工作流扩展就绪卡自动收敛为单行条并保留手动展开入口（零引擎、冷启动与安装流保持原样）；为已有消息的对话流补充上下 1px 淡边界与浅色滚动底面，消除双层边框嵌套噪音。
- **跨会话待确认修订折叠治理与发布门禁直达（`IDEA-0090`）**：`/api/studio/txns` 为待确认项补充脱敏 `sessionTitle`；阶段①对话页将其他会话遗留的待确认修订归入默认折叠区（不暴露原始内部会话 ID，支持就地采纳/放弃或直跳来源会话）；阶段⑤发布门禁卡在存在待确认修订时新增直达阶段①处理按钮。
- **并发半写读取韧性与 500 脱敏诊断日志（`IDEA-0088`）**：只读 `GET /api/studio/repo` 与 `GET /api/studio/state` 遇到并发半写配置解析异常时回退上次有效快照并标记 `staleWhileWriting`，同时保持写操作与审阅/发布门禁严格 fail-closed 拦截（409）；`server-dispatch` 为 `>=500` 响应输出单行结构化脱敏日志；前端在流式输出期间节流 SSE `refresh=1` 轮询风暴。
- **审阅内容哈希落盘修复与旧无哈希批准自动失鲜（`IDEA-0091`）**：修复 `POST /api/studio/decision` 因 `repo:<id>:` 前缀拆解误差漏写 `contentSha256` 的缺陷；统一前后端 `isReviewDecisionStale` 纯函数口径，历史无哈希且带时间戳的批准记录在 Git 脏树/未合入变更或非 Git 文件更新后自动失鲜重审（不影响 `baseline` 基线与内存夹具）。
- **顶栏「更多」菜单显示当前运行版本（`IDEA-0091`）**：`/api/health` 与 `/api/studio/state` 透出 `studioVersion`，顶栏「更多」菜单末尾展示 `Studio v0.14.2`（符合菜单无障碍语义且在同事只读模式物理零 DOM 隔离）。
- **统一空正文兜底与超时/中断状态徽章（`IDEA-0090`）**：抽取唯一纯函数 `resolveEmptyTurnFallback` 与 `resolveTurnStatusBadge` 供流式收口、授权续跑与刷新水合共用，清晰区分权限拦截、已产文件变更、`等待超时`、`执行中断` 与真实空回复。

## 0.14.1

- **修复 `pytest xunit1 + unittest.subTest` 远端收据误杀并补强 XML 防截断校验（`IDEA-0084`）**：`remote-receipts.mjs` 补强末尾闭合与非自闭合 `<testsuite>`/`<testcase>` 开闭数严格一致拦截（`400 TRUNCATED_JUNIT_XML`）及 `declaredSkipped` 计数校验，在结构完整且 `0 < total < declaredTests` 时安全放行 `subTest` 计数膨胀并输出 `subtestDelta` 与 `JUNIT_SUBTEST_COUNT_DELTA` 提示（`passed` 仍只计实测 `<testcase>`）。
- **修复失鲜审阅备注、摘要 API 过时批准与导收据后私改源码防线（`IDEA-0085`）**：所有非 `pending` 结论绑定 `contentSha256`，文档真实失鲜时清空备注框并只读提示上一版备注；`summary` API 与 `collectStudioSnapshot` 剔除哈希漂移的过时批准并单列 `staleApproved`；远端收据补齐 `tests`/`__tests__`/`scenes`/`apps` 指纹扫描与 `git status --porcelain -uall` 脏树检测，导入后改码或新增未跟踪源码立即降级失鲜。
- **变更 `e2e_test` 阶段②增量跳转与 `check-gates` 守护进程鲜度提示（`IDEA-0086`）**：已改动 `e2e_test` 保持 `reference` 不扩大阻断分母，在 `active` 待审列表旁新增轻量跳转按钮；`check-gates` 在 300ms 超时内探活同仓运行中守护进程并附非阻断 `runtimeFreshness` 提示（离线/超时静默，不改退出码）。
- **全站 Studio GUI 文案与按钮按自然工程风格重写（`IDEA-0087`）**：清理面向人类主界面的战报词、绝对化用语、江湖词与第二人称说教腔，精简顶栏与操作区偏长按钮为直陈「动作+对象」，将面向普通用户的裸露缩写转为自然中文并保留技术诊断面板精确术语，同步更新两份 `USER-GUIDE.md` 并新增全站文风反回潮守卫单测。

## 0.14.0

- **Python 字节码与虚拟环境缓存噪音过滤（`IDEA-0082`）**：在 `execution-txn-manager`（`write-lease.mjs` / `snapshot.mjs` / `draft-worktree.mjs`）与 `skill-family-execution-driver@0.3.3`（`workspace-diff.mjs`）统一跳过 `__pycache__`、`.pytest_cache`、`.mypy_cache`、`.ruff_cache`、`.venv`、`venv` 与 `.pyc`/`.pyo` 瞬态字节码缓存，避免污染事务变更列表与 `pending_confirm`，同时严格保留 `.py` 等源码与 L2 `doc_edit` 越权还原防线。
- **`artifact-graph validate` 结构化分级与非阻断提醒折叠（`IDEA-0081`）**：执行抽屉 `artifact_validate` 切换至 `--format json`（2MB 有界捕获），严格按结构化 `severity` 区分阻断错误与非阻断提醒；阻断项、解析失败与非空 `stderr` 全量置顶展开（fail-safe，移除下游保存预览 `.slice(0, 6)` 盲截断），仅显式 `warning`/`info` 按规则码聚合折叠并保留完整原始日志展开入口。
- **下游制品多选关联统一与剩余契约选择器补齐（`IDEA-0080`）**：将新建下游制品表单的 `feature` 与 `design` 升级为多选（保留 `autoLinkDesign`），抽离同层纯辅助模块 `requirements-mod-downstream-links.mjs` 并按仓内现成节点与双向合法关系动态呈现其余 8 类契约/上游节点折叠选择器；同步修复 `e2e_test` 全关系 frontmatter 渲染、编辑抽屉 `agent_skill`/`skill_test_plan` 候选映射及默认关系边配置。
- **非技能族项目 POC 实证与分工只读引导（`IDEA-0081`）**：严守五阶段架构，在阶段④非技能族准出门禁卡底部为非同事视角提供默认收起的纯只读折叠说明，清晰提示仓外隔离 POC 路径与人类把关/执行宿主/异构复核分工边界（技能族项目与同事只读视角下物理零 DOM）。

## 0.13.1

- **Day-0 首次体检与守卫门禁精准分层（`IDEA-0076`）**：`skill-family-studio doctor` 为 `governance-guard` 检查项补充 `status` 与 `severity`（`blocking` / `advisory`）；在全新未初始化或非支撑级消费目录尚未安装守卫时如实报告 `ok: false` 提示安装指引而不令 `doctor` 退出码失败，同时对已配置 `support` 支撑仓未装守卫以及漂移/旧版守卫继续保持硬阻断。
- **修复同会话续聊与换宿主分叉自动中止缺陷（`IDEA-0075` / `IDEA-0079`）**：重构前端会话分桶同步逻辑（同会话续聊禁碰空草稿桶、草稿升格同步更新活动会话指针、`forkedByHostSwitch` 换宿主分叉完整迁移流式状态并复位原桶），根除发送 `200` 后前端瞬时自发 `POST /api/studio/sessions/abort` 的问题。
- **修复审阅修订与「授权并续跑」409 死路及事务确认卡片隐藏按钮（`IDEA-0079` / `IDEA-0082` / `IDEA-0083`）**：逐篇审阅「保存意见并由智能体修订」对文档制品补传 `toolProfile: 'doc_edit'`；「授权并续跑」继承原轮次权限画像（审阅阻断期仅允许降级文档修订）并透传 `anchor` 与 `turnId`；修复前端将 L2 写事务 `committed`/`aborted` 误判为 L4 人工已确认/已放弃导致隐藏「确认采纳 / 放弃修订」按钮的状态撕裂。
- **远端测试收据上传控件、JUnit 防截断硬校验与非 Java 侧栏净化（`IDEA-0077` / `IDEA-0078` / `IDEA-0081`）**：阶段④远端收据面板新增浏览器本地选文件控件（上限 2MB、自动识别 XML/JSON）；服务端对多 `<testsuite>` 补齐未闭合标签与声明用例/失败数失配 `400` 强校验（杜绝截断假绿）；支持在阶段②待审期间暂存远端测试收据（琥珀暂存态，只读模式返回 `403`，阶段③改码、阶段⑤放行与受控 Git 提交门禁不变）；非 Java 真实项目隐藏侧栏 `glaf4-dev` 演示入口。

## 0.13.0

- **现代三栏自适应工作台与全站亮/暗双主题重构**：升级为三栏协作工作台骨架——左栏集中管理「我的项目」切换、新建/导入与可续聊协作会话；顶栏采用两行精简布局（静默健康灯与右上角唯一「更多」菜单收拢主题切换与操作手册）；「① 构想与对话」居中宽幅聚焦对话，「② 方案设计」至「⑤ 试用与发布」在桌面端右侧常驻实时协作对话栏与固定底输入框，窄屏自动折叠为上拉抽屉，业务同事只读模式下彻底隐藏全部研发与协作控件。
- **独立冷读审阅治理防死循环与审阅体验增强**：同一受审文档支持最多 3 轮全量零历史冷读，第 4 轮起由服务端强制切入定点复核模式（`verify_only`），仅核销前序未决阻断项与相对基准的修订差异并严守 P0 阻断红线；支持多轮审阅流实时进度横幅与随时取消、审阅归档缺少外部作者声明时界面内直接补填提交，以及 DeepSeek Harness（`dsh`）ACP 独立冷读模型透传与原始报错透出。
- **空闲心跳看门狗、自托管独立恢复页与终端事务回滚**：执行驱动升级至 `skill-family-execution-driver@0.3.2`，以空闲心跳看门狗替代固定硬超时；自托管更新时在内存中冻结静态 UI 快照并提供不依赖磁盘前端资源的 `/__rescue` 独立恢复页；新增 `check-gates`、`guard <install|status|uninstall>` 与 `txn <list|rollback>` 三个公开 CLI 子命令及退出码 `2`。
- **阶段 ④ 三轨多模态验证防自审加固与轻量化视觉基线**：轨道 2（独立盲走查）与轨道 3（独立界面与无障碍复核）强制选用具备视觉能力的独立宿主（默认 `kimi-code`，允许 `antigravity`），拒绝无视觉能力宿主自审自绿并新增 `403 SAME_SESSION_CROSS_TRACK_FORBIDDEN` 拦截同会话跨轨互签；移除随仓库携带的 40MB 像素基线 PNG，改为本地 `.runs/` 按需生成并显式区分无基线与强比对双态；同步清理最后 2 处脚本化点击并完成多视口视觉与交互缺陷清零。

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
