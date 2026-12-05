// @feature STU002
// @feature STU006

export const STUDIO_MANUAL_CHAPTERS = Object.freeze([
  {
    chapterId: 'prep',
    chapterBadge: '准备篇',
    chapterTitle: '准备篇：安装、多智能体池与带入项目',
    tabLabel: '准备篇',
    summary: '安装并登录至少 1 个受支持本机 CLI，了解不托管 API Key 的编排定位，并通过三条平行入口带入或新建项目。',
  },
  {
    chapterId: 'step-1',
    chapterBadge: '第 1 步',
    chapterTitle: '第 1 步：构想与对话',
    tabLabel: '① 构想与对话',
    summary: '用 @真实文件 或纯意图发起试做，经由 grill-me 动态单题追问与人话拍板理清边界，并在左栏持续管理可续聊会话。',
  },
  {
    chapterId: 'step-2',
    chapterBadge: '第 2 步',
    chapterTitle: '第 2 步：需求与设计',
    tabLabel: '② 需求与设计',
    summary: '通过折叠工程目录树、可点开的需求与设计主从详情，以及审阅意见原地拉起智能体异步修订，在本地闭环定稿。',
  },
  {
    chapterId: 'step-3',
    chapterBadge: '第 3 步',
    chapterTitle: '第 3 步：开发与任务',
    tabLabel: '③ 开发与任务',
    summary: '按仓短租约安全排队写盘、实时流式观战与 Token 计数、换宿主带摘要分叉与异构独立审阅，并统一查看外部 IDE 编队。',
  },
  {
    chapterId: 'step-4',
    chapterBadge: '第 4 步',
    chapterTitle: '第 4 步：测试与盲测',
    tabLabel: '④ 测试与盲测',
    summary: '点开测试用例与智能体分析补修，用单源 eval-vault 完成无小抄人工盲测，并守住含 pending_confirm 阻断的三真值门禁。',
  },
  {
    chapterId: 'step-5',
    chapterBadge: '第 5 步',
    chapterTitle: '第 5 步：试用与发布',
    tabLabel: '⑤ 试用与发布',
    summary: '在 v1 线上稳跑与 v2 固定路径草稿双轨间平滑演进，显式声明 runtimeLlm 边界，并通过纯净运行台与 #RET 退回队列形成闭环。',
  },
  {
    chapterId: 'colleague',
    chapterBadge: '同事端',
    chapterTitle: '同事端：纯净运行与异常退回',
    tabLabel: '同事纯净运行台',
    summary: '与制作者研发视图物理隔离，业务同事只看日常核验、签字放行与异常退回队列，不接触多智能体池或开发术语。',
  },
]);

export const STUDIO_GUIDE_MODEL = Object.freeze({
  title: 'Skill Family Studio 操作手册（跨智能体编排与分步骤指南）',
  subtitle: '本地跨智能体协作工作台：从梳理制度文档或业务想法出发，接入本机已登录的智能体助手，顺着「准备篇 + 第 1 步至第 5 步」完成对话梳理、需求设计、实现开发、测试盲测与安全交付（原始文件留在本机，外发前自动脱敏）。',
  whyItExists: [
    '无论是从零打磨一个轻量业务工具，还是协作治理一套跨仓技能族工程，日常往往卡在三件事上：不知道本机已装的编程智能体怎么协同分工、审阅改稿时反复手工复制粘贴提示词、改完规则又担心误伤正在给同事用的正式版本。',
    'Skill Family Studio 本身是纯本地跨智能体编排器，不充当模型提供方，也不托管或保存外部 API Key。工作台直接调度你电脑上已安装并登录的受支持命令行智能体（Claude Code、Codex、Kimi Code、DSH），并在外发前完成本地脱敏。界面围绕四区自适应骨架组织：左侧双区承载项目切换、当前项目的可续聊会话列表与左下角多智能体 CLI 池胶囊；顶栏串联「① 构想与对话」至「⑤ 试用与发布」五步主线；中央主舞台复用全站唯一的实时智能体协作会话与可点开列表详情；右侧常驻返工告警与本页准出体检单。面向业务同事则物理隔离为纯净运行台，不混入研发控件。',
    '在本地回环端口（默认 `127.0.0.1:57630`）内，工作台同样完整保留了面向工程治理的专业视图。左上角通过「当前项目：」切换仓库，可点击「＋ 添加本地项目」接入新目录，或点击「说明与来源」核对并覆写项目简介；中部并列「引导向导」「全周期协同」「审阅与对齐」「制品图谱」「运行监控」专业面板，右上角提供「模板新建」、「审阅进度：」与「导出 ▾」胶囊、「执行抽屉」、「手册」和「外观」。所有批注、结论、运行态会话与沙箱试跑记录均保存在工作台专属本地目录，不修改受审仓库受 Git 跟踪的文件。',
  ],
  mainlineChapters: [
    {
      chapterId: 'prep',
      heading: '准备篇：首次启动、多智能体 CLI 池与带入项目',
      lead: '开始前只需确认本机已安装并登录至少 1 个受支持编程 CLI，再按手头现状任选一条建项或接管入口即可进入工作台。',
      sections: [
        {
          title: '1. 桌面入口装机、本机智能体池与受控一键安装',
          points: [
            'Studio 默认离线本地运行，自身不存储也不要求填写外部 API Key，模型推理完全经由你本机已订阅并登录的命令行智能体完成。',
            '**安装或升级桌面快捷入口**：推荐先全局安装（`npm install -g skill-family-studio`），再运行 `skill-family-studio install-app --json` 在 macOS、Windows 或 Linux 生成持久桌面入口，无需手写终端命令即可双击直达工作台；临时体验也可直接运行 `npx skill-family-studio install-app --json`。后续卸载（`uninstall-app`）仅移除快捷壳，不会删除你的项目文件与智能体工作流扩展。',
            '**两步就绪检查与受控一键安装**：当前受支持的四类可驱动 CLI 为 **Claude Code（`claude`）**、**Codex（`codex`）**、**Kimi Code（`kimi`）** 与 **DSH（`deepseek-harness` / `dsh`）**。启动时工作台仅做零网络本地探查，同时核查：① 本机智能体 CLI 是否就绪；② 对应智能体内的必装工作流扩展（如 `artifact-chain-assistant`、`skill-family-test` 等）与配套 CLI 是否已安装。',
            '若发现缺项，工作台会在引导区直接提供「一键安装缺失组件」按钮：点击后先在界面展示完整的拟安装组件清单、目标安装目录与联网说明，**只有你主动点击「确认并开始安装」后才会从固定官方白名单源执行安装并自动复检亮绿灯**，未确认前不发起任何网络请求；如需离线或自行排障，也可展开查看手动命令。',
            '**首次进入六站全主线新手引导**：首次以作者身份打开工作台时，顶栏下方会自动出现不遮挡正文的六站引导条，依次带你认识四区骨架并高亮各阶段关键操作（① 构想与对话 → ② 方案设计 → ③ 开发与任务 → ④ 测试与盲测 → ⑤ 试用与发布与最右侧常驻准出清单）。你随时可以跳过引导，之后在顶栏「手册」或左下角引擎面板点击「重新看新手引导」即可从头重播（业务同事只读视角不会触发，也看不到重播与安装入口）。',
          ],
        },
        {
          title: '2. 三条平行建项与带入项目入口',
          points: [
            '**入口 1A：外部智能体 MVP 一键 `handoff` 接管**：如果你已经在命令行或编辑器里用外部智能体跑出了初版原型或草稿，可直接通过 `handoff` 一键交接进 Studio。同目录的可驱动宿主会自动执行原生尖端分叉并衔接完整记忆，其余离线来源（如 Antigravity、WorkBuddy、Qoder）则生成种子会话，进工作台就能接着聊。',
            '**入口 1B：导入或打开本地目录**：点击左栏顶部「导入既有目录」（专业视图下项目菜单为「＋ 添加本地项目」），选择本机已有的单技能族仓库、业务域多仓或普通文档文件夹，工作台保持原目录只读并自动识别项目结构（出于本地安全防逃逸守卫，待导入目录及父级路径不可包含符号链接跳板）。',
            '**入口 1C：空白新建项目**：从零启动新能力时，使用模板新建向导选择起步蓝图与许可画像，先零写入预演拟生成文件清单与摘要，人工确认后再在目标空目录原子落盘并挂载。',
          ],
        },
      ],
    },
    {
      chapterId: 'step-1',
      heading: '第 1 步（① 构想与对话）',
      lead: '先把业务目标、真实样表与边界判据聊清楚，再让智能体动手生成初版制品，从源头避免做偏。',
      sections: [
        {
          title: '1. 用 `@真实文件` 或纯意图发起试做与防泄密预览',
          points: [
            '在对话输入区直接说明想解决的业务问题，或通过 `@真实文件` 挂载本地文档、规则说明与业务样表。',
            '涉及表格数据时遵循零字节选表防泄密原则：未勾选的工作表不会读取内容；发往公网模型前自动识别手机号、底价、私密凭据等敏感列并替换为仿真替身数据。',
            '大表格与网页试跑结果在中央预览抽屉里分页展示，支持一键跳至末行，同时不遮挡右侧常驻的阶段进度与体检栏。',
          ],
        },
        {
          title: '2. `grill-me` 动态单题追问、只读四维体检条与人话拍板卡',
          points: [
            '彻底告别过去需要手工填完 4 格静态输入框的表单流程。进入澄清后，智能体会按 `grill-me` 节奏每次只追问 1 个关键缺口，并给出可直接点选的快捷选项。',
            '对话输入区下方与右侧体检栏同步呈现只读四维体检状态，对应 **C1 本体边界**、**C2 输入事实**、**C3 成功判据**、**C4 执行方法与红线**。智能体每轮只能给出待确认提议，不能替你宣布已确认；你修改了前面范围时，依赖它的后续维度会自动标为待复核。',
            '四维收敛后在人话拍板卡上签字放行，才进入初版制品生成；你亲手改过的关键金额、天数或口径数值会自动加上 `lockedUserEdits` 红线锁，防止后续轮次被模型悄悄改回。',
          ],
        },
        {
          title: '3. 左侧可续聊会话列表',
          points: [
            '左栏中部集中维护当前项目的全部 Studio 可续聊会话，「运行中」和「等你确认」自动置顶，下方按最近活跃时间排序，每条清晰标出业务标题、关联制品、真实宿主徽标与状态点。',
            '一条会话终生绑定恒定工作目录，防止跨目录续聊断裂；已经跑完的会话也可以随时点开继续追问，或从某轮分叉出一条新分支独立探索。',
          ],
        },
      ],
    },
    {
      chapterId: 'step-2',
      heading: '第 2 步（② 需求与设计）',
      lead: '对应顶栏阶段二分组中的「② 需求清单」与「② 制品图谱」，把阅读、查重、批注与智能体改稿收在同一画面里完成。',
      sections: [
        {
          title: '1. `Artifact Graph` 默认折叠工程目录树',
          points: [
            '已建链项目按「`artifacts/` 图谱分层」「源码与技能目录」「业务样表与说明文件」三组清晰组织，未建链项目按真实文件夹树组织，初始默认展开分组不超过 1 个，避免打开即被平铺文件淹没。',
            '图谱画布支持固定坐标浏览、仅看上下游关联子图、缩放复位以及嵌入式业务逻辑图对照，本地源文件一有改动右侧立即实时感知并提醒复核。',
          ],
        },
        {
          title: '2. 列表全量可点开，原地与智能体探讨或修订',
          points: [
            '需求清单、二维切片看板与设计文档列表不再是只能看不能点的静态列表。点击任意一条即可展开主从详情面板，查看完整正文、上下游关联和当前审阅状态。',
            '在详情面板或图谱阅读器里，你可以直接发起只读探讨（「先探讨一下」/ 核对影响面），也可以直接派发可执行修订（「按意见修改正文」），系统按条目锚点自动复用或懒创建专属会话。',
          ],
        },
        {
          title: '3. 审阅文档原地异步修订、内联 Diff 与 CAS 原子放弃',
          points: [
            '审阅正文发现问题时，写下章节批注或结论备注并点击「需修改」，工作台会先持短租约落盘审阅意见，再在后台原地拉起智能体异步改稿，不再需要手动复制粘贴 Markdown 提示词到外部窗口。',
            '修订完成后，该条目自动从「需修改」回流为「审阅中」待你核验，并在会话内呈现按制品分组的结构化 Diff 卡片（清晰区分智能体改动与运行期未归因变动）。',
            '核对无误后点击「确认采纳」即可解除待确认治理态；若不满意，可整批或逐文件点击放弃修订。放弃操作走 CAS（比较并交换）原子校验：磁盘哈希与该轮落盘结果一致时从前像无损还原，若其间已有后续改动则自动拒止防误覆盖。派生文件（如版本锁与跨仓绑定）与只读原制度文件默认受护，严禁智能体误改。',
          ],
        },
      ],
    },
    {
      chapterId: 'step-3',
      heading: '第 3 步（③ 开发与任务）',
      lead: '多智能体进入真实编码与改稿阶段时，由单仓写租约守住文件安全，由实时流式观战与异构审阅守住工程质量。',
      sections: [
        {
          title: '1. 按仓全写者短租约排队与跨仓并发',
          points: [
            '同一仓库内的所有写者——无论是智能体执行修改，还是需求处置落盘、测试收据写入、版本锁刷新与 CAS 放弃修订——都共用同一把按仓隔离的写租约。',
            '租约只在「采集前像 → 执行写入 → 归因落账」期间短暂持有，进程退出即立刻释放，绝不跨越人类查看 Diff 的等待期；默认不擅自创建 Git Worktree。同仓并发写由服务端自动排队，只读思考与跨仓库操作互不阻塞。',
          ],
        },
        {
          title: '2. 实时流式观战、Token 计数、安全中止与授权续跑',
          points: [
            '全站统一复用实时智能体协作会话原语，实时呈现当前所处阶段（排队中、思考中、写入中）、工具调用动态、真实宿主徽标与累计 Token 计数。',
            '运行中随时可以点击中止并纠偏；即使轮次被中止或遇到额度报错，已写入的文件变动仍会正常归因出 Diff，不留糊涂账。遇到沙箱或工具权限拦截时，可直接在会话内确认授权并续跑。',
          ],
        },
        {
          title: '3. 换宿主带摘要分叉与异构独立审阅',
          points: [
            '同一会话首轮绑定宿主后不原地覆写底层会话标识；当你切换另一类 CLI 接手或复核时，系统自动执行「换宿主带摘要分叉」，带着上下文摘要派生一条新会话，原会话记录完整保留。',
            '配置了 2 个及以上 CLI 时，可指定主执行者写代码、另一家异构宿主做独立只读审阅。如果本机只装了 1 个可用 CLI，系统会如实标明「同模型自审（非异构独立审阅）」，并且不把自审计入正式发布独立审阅门禁。',
          ],
        },
        {
          title: '4. 外部 IDE 只读编队监控',
          points: [
            '你在 Antigravity、Claude Code、Codex、Kimi Code 等外部环境里直接运行的会话轨迹，统一收口在「③ 开发与任务」的编队监控面板中只读呈现，绝不混入左栏 Studio 可续聊会话列表。',
            '可以把零散会话人工固定到对应实施任务上方便追踪，也可以在需要 Studio 接手推进时显式点击接管，派生为一条可续聊的 Studio 会话。窄屏编辑器侧栏打开工作台时，界面会自动切换为紧凑单栏遥控视图。',
          ],
        },
      ],
    },
    {
      chapterId: 'step-4',
      heading: '第 4 步（④ 测试与盲测）',
      lead: '把自动化测试、真实业务样例盲测与待确认治理态合为同一套发布前门禁，避免带病上线。',
      sections: [
        {
          title: '1. 点开测试用例直接分析与补修',
          points: [
            '测试方案列表里的每一条用例都支持点击展开详情，查看命令、断言摘要与实时输出日志；定位失败原因或补充覆盖时，可以直接原地拉起智能体分析根因或补修用例。',
            '支持一键运行冒烟集与全量测试，也能只跑单条测试文件做快速排查；所有测试日志和通过回执统一保存在工作台本地运行目录，不污染项目源码。',
          ],
        },
        {
          title: '2. 单源 `eval-vault` 无小抄人工盲测',
          points: [
            '把典型业务样例和期望结论（放行或拦截）统一保存在单源 `eval-vault` 盲测库中。遇到金额、天数等关键数值门槛时，按提示补齐准确数字与单位，系统自动构造临界样例做边界核验。',
            '盲测在看不到规则内部实现小抄的条件下运行，逐条给出命中得分；只有全部样例判对，盲测节点才会亮起 ✓。',
          ],
        },
        {
          title: '3. 三真值发布门禁与 `pending_confirm` 阻断',
          points: [
            '正式发布前必须同时满足三道真值检查：审阅零未决问题、全套自动化测试通过且与当前磁盘摘要一致、盲测全量命中。',
            '除此之外，只要仓内仍有智能体改完但你尚未点击「确认采纳」的 `pending_confirm` 制品，发布门禁也会强制保持锁定，直到你逐项确认采纳或放弃修订。',
          ],
        },
      ],
    },
    {
      chapterId: 'step-5',
      heading: '第 5 步（⑤ 试用与发布）',
      lead: '线上正式版稳跑给同事用，新改动在隔离草稿里打磨验收，达标再平滑切换，同时把同事的异常反馈接回下一轮迭代。',
      sections: [
        {
          title: '1. `v1` 线上稳跑与 `v2` 固定路径隔离草稿',
          points: [
            '首次达标发布成为线上正式版（`v1`）后，后续要升级规则或代码时会在固定路径的 `v2` 隔离草稿工作树中演进。因为草稿工作树路径恒定，智能体在同一草稿轨道内可以连续多轮续聊不断链，提交时再将增量改动与删除记录同步回草稿存储。',
            '改到一半不想继续时，随时点击「放弃草稿」即可安全撤回，正在服务同事的线上正式版毫发无损；全部门禁重新变绿后再一键切换为新的正式版，并保留历史正式版快照用于版本回退。',
          ],
        },
        {
          title: '2. 声明式 `runtimeLlm` 运行期边界',
          points: [
            '每个待发布资产在发布门禁中必须显式声明 `runtimeLlm` 运行依赖：`none` 表示纯确定性脚本或规则工具，运行期零模型依赖；`required` 表示运行期需要调用大模型推理。',
            '标为 `required` 的资产运行期统一依托本机已安装的受支持 CLI 宿主执行，不要求业务侧再去申请和粘贴 API Key；如果目标机器尚未安装可用 CLI，启动时会直接展示清晰的 CLI 安装引导。',
          ],
        },
        {
          title: '3. 业务同事纯净运行台与 `#RET` 异常退回队列闭环',
          points: [
            '分享给业务同事或以只读消费角色打开时，界面物理隔离为纯净的日常运行台：多智能体 CLI 池、可续聊会话列表、工作流派发与开发术语全部隐藏，编辑与越权发布控件彻底禁用。',
            '业务同事只需核对结果并签字放行；遇到错判或特例时提交退回说明，系统将其作为 `#RET` 样本写入多条退回队列（支持同机直推与离线包回传，多条退回单依次排队不互相覆盖）。',
            '作者端收到 `#RET` 退回样本后，右侧进度栏立即点亮待复核提醒，并可直接按样本拉起修复会话：在第 2 步修正规则，同时自动把该样本加锁沉淀到第 4 步 `eval-vault` 盲测题库，确保同类错题不再复发。',
          ],
        },
      ],
    },
  ],
  conversationalStart: {
    title: '一、零门槛开启：直接对智能体说一句话即可',
    intro: '除了直接双击打开工作台，你也不需要记住启动参数或手写配置文件。在正在工作的项目目录里，直接对你的编程智能体（如 Antigravity / Claude Code / Codex / Kimi Code / DSH）说出意图即可：',
    samplePrompts: [
      { intent: '想看全盘结构或开始审阅', say: '“打开工作台，带我看下这个项目的设计。”' },
      { intent: '想核对需求拆分与实现对齐', say: '“打开逐项审阅，帮我核对需求进展和代码锁有没有漂移。”' },
      { intent: '想盯长程任务和多智能体协作', say: '“打开运行监控，看看任务推进树和派出去的子会话跑到哪一步了。”' },
    ],
    behindTheScenes: [
      '第一步（静默体检）：智能体先运行只读探针 `inspect-setup`，自动识别当前目录属于单技能族仓、高阶规划仓、子技能项目还是多仓父目录，并检查是否已绑定上下游仓库或存在活跃运行记录。',
      '第二步（智能决策）：如果是无上下游绑定的单技能族项目，智能体默认传入 `--scan-roots none` 仅加载当前仓库，避免混入父目录中的无关项目，并直接拉起控制台。',
      '第三步（按需确认范围）：只有检测到当前仓库绑定了上下游仓库且尚未创建 `.studio-workspace.json` 时，智能体才会用大白话请你在“仅聚焦本仓 / 自动纳入关联上下游仓 / 指定目录”中三选一。',
    ],
  },
  usageModes: [
    {
      id: 'single-repo',
      title: '单技能族项目模式（聚焦本仓、零配置即开）',
      audience: '适合独立开发或验收单一技能族的开发者与审阅者',
      whenToUse: '当你只关心当前这一个仓库里的“用户故事 / 需求 → 详设 → 代码与测试锁”全链路时使用。',
      howItWorks: '系统自动读取本仓 `artifact-graph.config.yaml` 与标准 `artifacts/` 目录，不混入父目录其他项目。进入「审阅与对齐」第 ① 步可先体检核心源码与 `SKILL.md` 是否已被版本锁认领，再点「下一步：开始逐篇审阅正文 →」进入正文签收。',
    },
    {
      id: 'domain-portfolio',
      title: '业务域多仓套组模式（1 个高阶规划仓 + N 个子技能族详设仓）',
      audience: '适合跨仓规划架构师、产品负责人与多仓协同团队',
      whenToUse: '当一个业务域由“1 个高阶规划仓（总体需求与业务流程） + 多个子技能族仓（各自落地详设与代码）”组成时使用。',
      howItWorks: '由智能体代写或在规划仓根目录放置 `.studio-workspace.json`（也可写在 `artifact-graph.config.yaml` 顶层的 `studio` 节），声明 `scanRoots`、`groupLabels` 与 `collections`。配置后即可在同一界面查看跨仓双向对齐总览表并一键跨仓互跳。',
    },
  ],
  roleRoutes: [
    {
      id: 'pm-review',
      roleTitle: '路线一：产品负责人 / 业务需求验收（4 步完成签收）',
      when: '适合按“诉求 → 拆解去向 → 验收结论”逐项核对全部设计，顺着界面引导点击即可完成签收。',
      steps: [
        {
          step: 1,
          title: '在顶栏左上角确认、添加或编辑当前项目',
          detail: '点击左上角「当前项目：」展开下拉列表，可用「输入仓库名、分组或说明过滤…」筛选项目，或点击「＋ 添加本地项目」接入新仓库。点击「说明与来源」可核对项目简介来源并保存自定义说明，点空白处或按 Escape 即可收起。',
          actionId: 'open-repo-switcher',
          actionLabel: '打开项目切换器 ▾',
        },
        {
          step: 2,
          title: '核对「① 核对需求与代码对齐」',
          detail: '进入「审阅与对齐」，顶部依次排列「① 核对需求与代码对齐」「② 按顺序逐篇审阅」「③ 导出验收结论」三步引导条。你可勾选「双向告警」筛选异常并点击下游胶囊跨仓跳转，核对无误后点击「下一步：开始逐篇审阅正文 →」进入第 ② 步。',
          actionId: 'go-tab-alignment',
          actionLabel: '查看需求对齐总览 →',
        },
        {
          step: 3,
          title: '在折叠目录树中按「① 用户故事 → ③ 需求总纲」批注签收',
          detail: '第 ② 步左栏可用「搜索文档标题或内容摘要…」穿透筛选，点击「跳至下一项待审条目 →」会自动跳过底部的结构化契约。阅读正文时可点「#章节批注」填写意见，再点「＋ 添加批注（自动转入审阅中）」（未提交内容标为「草稿」）；若需修改可直接原地派发智能体异步修订，确认无误后点击「通过并审下一项 →」完成签收。',
          actionId: 'start-guided-review',
          actionLabel: '开始逐篇批注签收 →',
        },
        {
          step: 4,
          title: '点击「③ 导出验收结论」完成交付',
          detail: '审阅完成后，点击「③ 导出验收结论」或顶栏「审阅进度：」旁的「导出 ▾」拉起导出抽屉。抽屉内支持「一键复制 Markdown 验收单」、「下载 Markdown 验收单」与「下载 JSON 台账」，完成后点「关闭」或按 Escape 退出。',
          actionId: 'open-export-drawer',
          actionLabel: '打开验收单导出抽屉 →',
        },
      ],
    },
    {
      id: 'dev-arch',
      roleTitle: '路线二：架构师 / 技能族开发者（3 步全局对齐与排错）',
      when: '适合改完详细设计或新增代码与技能入口后，快速确认上下游依赖不断链、代码已被版本锁认领且无跨仓漂移。',
      steps: [
        {
          step: 1,
          title: '在「制品图谱」看全局依赖与嵌入式业务逻辑图',
          detail: '点击「制品依赖图谱」查看六层依赖关系，可使用「仅看上下游关联子图」、「重置视角」与「全屏画布」（全屏下可点「退出全屏」或「退出全屏对照右侧正文 →」）。切换到「Archify 业务逻辑图」可内嵌缩放浏览流程图，点击节点直跳右侧章节。',
          actionId: 'go-tab-graph',
          actionLabel: '打开宽屏制品图谱 →',
        },
        {
          step: 2,
          title: '检查代码锁认领与双向漂移',
          detail: '进入「审阅与对齐」第 ① 步，重点排查 `UNALLOCATED_ACTIVE_DEMAND`、`UPSTREAM_DESIGN_CHANGED` 与 `DOWNSTREAM_DESIGN_EVOLVED` 跨仓告警。同时核对下方单仓内部体检是否存在 `UNCLAIMED_IMPLEMENTATION_ENTRY`，悬停表头可查看具体说明。',
          actionId: 'go-tab-alignment',
          actionLabel: '核对代码锁认领体检 →',
        },
        {
          step: 3,
          title: '跨仓对照正文并核对同源 JSON 契约',
          detail: '点击总览表下游胶囊或子仓正文顶部的上游链接，即可跨仓对照原文。核对字段约束时，可点击「查看对应的结构化数据契约」或「切换到对应的人读版 Markdown 文档」，并在「结构化可读摘要」与「{ } 原始源码」之间自由切换。',
          actionId: 'go-tab-cross-doc',
          actionLabel: '定位跨仓/告警条目对照 →',
        },
      ],
    },
    {
      id: 'fleet-supervisor',
      roleTitle: '路线三：长程任务与多智能体监督（3 步盯控）',
      when: '适合主智能体拆出多波次任务或派出子智能体编队干活时，直观掌握推进卡点、协作往来和试跑对账结论。',
      steps: [
        {
          step: 1,
          title: '在双栏主从视图「任务推进树」查看活跃与历史执行计划',
          detail: '进入「运行监控」后，左侧「执行计划清单」支持「搜索计划标题、摘要或仓库…」。右侧展开进度条，支持切换「全部任务树」、「仅看未完成」与「聚焦当前活跃链路」。若当前仓无记录而工作区其他仓已有任务，可一键展开全工作区任务或跳往最近活跃仓库。',
          actionId: 'go-tab-runtime',
          actionLabel: '打开任务推进树 →',
        },
        {
          step: 2,
          title: '看「智能体会话编队」双栏掌握多智能体协同全貌',
          detail: '切换到「智能体会话编队」，左栏「会话编队」支持「筛选编队标题、摘要或仓库…」与「↻ 刷新日志」。点选会话后，右栏支持「已锁定会话：」过滤、「搜索会话…」以及按「最早」或「最新」定位，底部事件检查器支持切换「原文」、「Markdown」与「复制」。',
          actionId: 'go-tab-fleet',
          actionLabel: '打开会话编队面板 →',
        },
        {
          step: 3,
          title: '看到「无卡死」可放心跳过「异常排障」',
          detail: '子页签自带实时健康灯，「异常排障」显示「无卡死」时代表运行正常，平时无需点开。仅当出现告警时再点入排查超时排他文件锁与状态哈希链；点击「运行隔离沙箱演练」可体验观测流程，持锁时点「释放沙箱锁」即可解除。',
          actionId: 'go-tab-diag',
          actionLabel: '打开底层排障诊断 →',
        },
      ],
    },
  ],
  perPageAnatomy: [
    {
      page: '全局顶栏与左栏双区（所有页面固定可见）',
      when: '无论处于哪个页签，随时切换仓库、续聊 Studio 会话、管理本机多 CLI 池、导出验收单或翻阅操作手册。',
      actionId: 'open-repo-switcher',
      actionLabel: '打开项目切换器 ▾',
      areas: [
        '左侧双区与项目入口：「当前项目：」切换器（含「输入仓库名、分组或说明过滤…」、「模板新建」、「＋ 添加本地项目」与「说明与来源」），中部列出当前项目的 Studio 可续聊会话，左下角引擎胶囊管理 Claude Code、Codex、Kimi Code、DSH 主审配置与隐私档位。',
        '居中主导航：标准五步页签覆盖「① 构想与对话」至「⑤ 试用与发布」，专业工程视图保留「引导向导」「全周期协同」「审阅与对齐」「制品图谱」「运行监控」入口。',
        '右侧工具区：「审阅进度：」与「导出 ▾」抽屉按钮、「执行抽屉」开关、「手册」开关与「外观」主题切换（「模板新建」同时提供在「全周期协同」向导区）。',
      ],
    },
    {
      page: '全周期协同与模板新建向导（里程碑、编排蓝图与标准建项）',
      when: '从零创建符合工程与许可证规范的新技能族项目，或检查多会话编排蓝图是否具备异构独立审阅与人工确认门禁时使用。',
      actionId: 'go-tab-lifecycle',
      actionLabel: '前往全周期协同 →',
      areas: [
        '多会话编排蓝图画布：用受限枚举配置协调、执行、独立审阅与受控写入节点，实时校验连通性、防自审规则与人工确认门禁，并生成 `blueprintRef` 摘要。',
        '模板新建向导：选择起步蓝图与许可画像后，先零写入预演完整拟写文件清单与 `planDigest`，勾选人工确认后再在空目录原子生成项目并挂载进工作台。',
      ],
    },
    {
      page: '制品图谱页（全局结构、折叠工程目录树与关系视图）',
      when: '初次熟悉项目架构、核对需求到场景与测试的连线，或对照嵌入式业务逻辑图阅读正文并发起智能体探讨时使用。',
      actionId: 'go-tab-graph',
      actionLabel: '前往制品图谱 →',
      areas: [
        '工具栏左区：切换「制品依赖图谱」与「Archify 业务逻辑图」，或点击「开始按推荐顺序审阅」。',
        '工具栏右区：提供「仅看上下游关联子图」、平滑缩放、「重置视角」与「全屏画布」；全屏下可点击「退出全屏」或「退出全屏对照右侧正文 →」。',
        '固定坐标画布与右侧正文区：点选节点不改变全图坐标，目录树默认展开不超过 1 组，全屏状态下按 Escape 可随时退回双栏对照视图。',
      ],
    },
    {
      page: '审阅与对齐页（三步对齐、原地修订与签收）',
      when: '核对跨仓需求拆分与代码双锁对齐、按阅读优先级逐篇批注、原地拉起智能体异步修订并导出验收结论时使用。',
      actionId: 'go-tab-review',
      actionLabel: '前往审阅与对齐 →',
      areas: [
        '顶部三步引导条：串联「① 核对需求与代码对齐」、「② 按顺序逐篇审阅」与「③ 导出验收结论」，筛选 0 结果时提供「清空筛选条件」一键恢复。',
        '左栏六组折叠目录树：依次为「① 用户故事」「② 生命周期讲解」「③ 需求总纲」「④ 场景剧本」「⑤ 领域模型与架构设计」及「附：结构化配置与契约（自动核验，免逐篇审读）」。',
        '右侧正文区：顶部提供「通过并审下一项 →」、「切换到对应的人读版 Markdown 文档」、「查看对应的结构化数据契约」及「结构化可读摘要」与「{ } 原始源码」切换。',
        '底部停靠批注栏：提供「审阅签收」状态区（「标为已通过」「标为审阅中」「需修改」「暂缓」「重置待审」与「审阅结论备注」），批注支持「标为已解决」、「重新打开」、「删除」及「撤销并回到该篇」。点击「需修改」并附意见可直接派发智能体异步修订，完成后自动回流「审阅中」。',
      ],
    },
    {
      page: '运行监控页（健康灯与外部 IDE 编队观测台）',
      when: '实时盯控长程任务推进树、追踪外部 IDE 多智能体会话委派、运行最小样例沙箱试跑或排查超时文件锁时使用。',
      actionId: 'go-tab-runtime',
      actionLabel: '前往运行监控 →',
      areas: [
        '双层监控工具栏：顶层含「任务推进树」、「智能体会话编队」、「异常排障」、「实时同步中」与「运行隔离沙箱演练」（持锁时显示「释放沙箱锁」）。',
        '范围与挂载栏：次层切换「聚焦当前项目」或「全工作区监控源聚合」，支持「+ 添加日志来源」，并对自定义监控源提供「编辑」与「移除」。',
        '任务推进树与最小样例试跑：任务树左栏为「执行计划清单」，右栏支持「全部任务树 / 仅看未完成 / 聚焦当前活跃链路」。试跑视图在禁网临时沙箱执行样例并核对会话轨迹反伪造结论。',
      ],
    },
  ],
  alignmentGuide: {
    satisfactionStates: [
      {
        code: 'verified_satisfied',
        badge: '✅ 已验证满足',
        meaning: '下游承接目标齐全、上下游摘要一致、`traceability-version-lock.json` 具备新鲜的代码锁与测试锁，且同时检测到全部通过并与当前磁盘摘要一致的自动化测试回执。绝不把静态有锁误当成实测已过。',
      },
      {
        code: 'traceability_locked',
        badge: '🔗 追溯双锁齐备',
        meaning: '下游目标存在、上下游摘要一致，且具备新鲜的 `implements` 代码锁与非空 `verifies` 验证锁；但尚未检测到通过的自动化测试执行回执，跑通测试回执后会自动升为「✅ 已验证满足」。',
      },
      {
        code: 'partially_allocated',
        badge: '🔵 部分覆盖',
        meaning: '需求已拆出部分下游承接，但 `remainingScope` 仍列有未覆盖范围，界面会逐条标出待落地的部分。',
      },
      {
        code: 'allocated_in_progress',
        badge: '⏳ 已派单推进中',
        meaning: '需求已分配给下游技能族仓，但下游目标尚在完善、存在摘要漂移，或代码与测试锁尚未齐备。',
      },
      {
        code: 'not_applicable',
        badge: '⚪ 按处置不计满足',
        meaning: '该需求已明确标记为暂缓（`deferred`）、合并（`merged`）或废弃（`abandoned`），不会混入已满足比例虚增进度。',
      },
    ],
    driftChecks: [
      {
        code: 'UNALLOCATED_ACTIVE_DEMAND',
        badge: '🔴 高阶漏拆',
        meaning: '高阶规划仓中有活跃（`allocated`）需求，但 `allocations` 列表为空，尚无下游子仓认领。',
        action: '补齐目标子仓承接关系，或在确认后将该需求标记为暂缓或合并。',
      },
      {
        code: 'UPSTREAM_DESIGN_CHANGED',
        badge: '🟠 高阶已变待同步详设',
        meaning: '高阶需求原文自上次绑定以来发生过修订，下游子仓的详细设计尚未同步更新摘要。',
        action: '点击下游胶囊进入子仓核对变动，更新详设并刷新 `upstream-bindings.json`。',
      },
      {
        code: 'DOWNSTREAM_DESIGN_EVOLVED',
        badge: '🟠 详设已演进待回写高阶',
        meaning: '子仓在实现过程中更新了详细设计，但高阶规划仓的 `portfolio-allocations.json` 仍记录旧摘要。',
        action: '点击「↖ 上游高阶来源」回到高阶规划仓核实影响，刷新双向绑定摘要。',
      },
      {
        code: 'UNCLAIMED_IMPLEMENTATION_ENTRY',
        badge: '🟠 单仓代码/技能未认领',
        meaning: '匹配 `implementationSurface.entryGlobs` 的核心源码或 `SKILL.md` 入口尚未在 `traceability-version-lock.json` 中绑定追溯锁。',
        action: '在对应源码或技能入口补齐 `@feature` / `@scenario` 注解，并运行 `artifact-graph version-lock refresh --all`。',
      },
    ],
  },
  statusRules: [
    {
      code: 'pending',
      badge: '待审阅',
      trigger: '尚未添加未解决批注且无终态结论，或点击「重置待审」清除旧结论（若仍有未解决批注则保留为审阅中）。',
      meaning: '表示这篇制品尚未进入实质审阅，会排在待审引导队列最前面。',
    },
    {
      code: 'reviewing',
      badge: '审阅中',
      trigger: '新增至少 1 条未解决批注时自动点亮，或智能体按「需修改」完成异步修订后自动回流至此状态，也可手动点击「标为审阅中」作为阅读书签。',
      meaning: '表示审阅者正在核读问题或复核智能体改稿结果；当所有批注解决或删除且无终态结论时，会自动回到「待审阅」。',
    },
    {
      code: 'changes_requested',
      badge: '需修改',
      trigger: '附带至少 1 条未解决批注或填写结论备注后，点击「需修改」提交（全空时自动拦截防误触），可同步拉起智能体原地异步修订。',
      meaning: '明确要求按批注返工修订；修订落盘后自动流转回「审阅中」并标记待确认采纳，修订失败或放弃修订则保留本状态。',
    },
    {
      code: 'approved / deferred',
      badge: '已通过 / 暂缓',
      trigger: '点击「标为已通过」（或「通过并审下一项 →」，支持「撤销并回到该篇」）完成签收，或点击「暂缓」留待后续轮次。',
      meaning: '当前轮次已有明确结论，自动引导队列会跳过该篇并定位下一篇待审条目。',
    },
  ],
  shortcutsAndGuards: [
    { key: 'Cmd / Ctrl + K（⌘K）', desc: '全局快速聚焦当前页签的主搜索框；若当前页无搜索框，则自动展开左上角项目切换器并聚焦过滤框。' },
    { key: 'Cmd / Ctrl + ,（⌘,）', desc: '呼出或收起引擎与环境面板，无需重启窗口即可热切换工作目录、新建空白项目、调整多 CLI 主审分工或隐私档位。' },
    { key: 'Cmd / Ctrl + E（⌘E）', desc: '在「标准五步编排主线」与「专业工程全景面板」之间无损切换，不丢失当前项目与会话上下文。' },
    { key: 'Escape', desc: '按优先级依次关闭解释气泡、引擎环境面板、「执行抽屉」、「添加项目 / 说明与来源」弹窗、「+ 添加日志来源」弹窗、导出抽屉、项目下拉菜单或图谱全屏视图。' },
    { key: 'Enter（审阅结论备注框内）', desc: '立即保存备注与当前结论；若批注输入框仍有未提交草稿，会一并自动保全落盘。' },
    { key: '跨跳转草稿自动暂存（草稿）', desc: '批注框或备注框内未提交的文字会按仓库与条目实时暂存，切篇、切页签或切仓后再回来会自动还原。' },
    { key: 'Ctrl / Cmd + 滚轮 & 重置视角（DAG 图谱）', desc: '在 40%～240% 范围内平滑缩放图谱画布，点击「重置视角」可一键复位缩放比例与拖拽位移。' },
    { key: '0 匹配快速恢复（清空筛选条件）', desc: '对齐表、审阅目录树、任务树与事件检查在筛选出 0 条结果时，均就地提供「清空筛选条件」一键恢复。' },
    { key: '批注防丢字、空退回拦截与 CAS 放弃保护', desc: '点「需修改」前须有批注或备注；点「重置待审」时若有未解决批注会弹出提示条说明原因并保持审阅中，签收后 5 秒内可撤销；放弃修订前执行磁盘哈希比对，防止覆盖后续改动。' },
  ],
  faq: [
    {
      q: '为什么工作台里没有填写 API Key 的入口？没有装命令行智能体怎么办？',
      a: 'Skill Family Studio 定位为纯本地跨智能体编排器，不托管也不存储你的 API Key，所有推理都复用你本机已安装并登录的受支持 CLI（Claude Code、Codex、Kimi Code、DSH）。如果本机暂时没有可用 CLI，首次打开或点击左下角引擎胶囊都会给出清晰的安装与登录引导，装好任意 1 个即可开始使用。',
    },
    {
      q: '同一仓库里同时触发改稿、保存需求或放弃修订，会不会把文件写乱？',
      a: '不会。工作台按仓库维度维护全写者短租约，智能体修改、需求处置落盘、测试收据写入、版本锁刷新和 CAS 放弃修订都会在服务端自动排队；租约在写入并归因完成后立刻释放，不跨越人工查看 Diff 的时间，也默认不新建 Git Worktree。只读思考和跨仓库任务可以并行推进。',
    },
    {
      q: '只有 1 个受支持 CLI 时，还能做异构独立审阅吗？',
      a: '单宿主环境下仍可发起复核，但界面会如实标注「同模型自审（非异构独立审阅）」，不会把自审结果充当正式发布的独立审阅门禁。建议至少配置 2 个受支持 CLI，分别指定为默认主执行者与默认独立审阅者。',
    },
    {
      q: '为什么项目下拉框里默认只显示当前这一个仓库？怎样同时查看多个关联仓库？',
      a: '在无上下游绑定的独立单仓启动时，智能体默认传入 `--scan-roots none` 只聚焦当前仓库，避免混入同级目录中的无关项目。需要同时审阅多个仓库时，可在下拉框点击「＋ 添加本地项目」，或让智能体生成 `.studio-workspace.json`。',
    },
    {
      q: '列表最下面「附：结构化配置与契约（自动核验，免逐篇审读）」是什么？审阅时一定要一个个点开吗？',
      a: '它们是供自动化脚本与门禁校验读取的结构化数据契约，自动审阅动线会默认跳过它们，优先带你读完人读文稿。需要核对字段细节时点开即可查看「结构化可读摘要」或「{ } 原始源码」，并可一键切回对应的人读文档。',
    },
    {
      q: '业务同事打开分享出去的运行台，会不会误改规则或看到研发会话？',
      a: '不会。制作者视角与业务同事运行视角物理隔离：同事端隐藏左栏会话池、多 CLI 胶囊与全部开发编辑控件，只保留日常核验、签字放行与 `#RET` 异常退回队列。所有审阅批注、运行态会话与试跑日志也统一保存在工作台专属本地目录，不弄脏受审项目的 Git 工作区。',
    },
  ],
});

export const STUDIO_FIVE_BEAT_MANUAL_STEPS = Object.freeze([
  {
    stepId: 'J1-S01-preentry-bind',
    stepNumber: 1,
    journeyId: 'J1',
    chapterId: 'prep',
    chapterBadge: '准备篇',
    chapterTitle: '准备篇：安装、多智能体池与带入项目',
    moduleId: 'dialogue',
    moduleLabel: '准备篇',
    title: '首次启动：检查本机 CLI 池与带入项目',
    intent: '确认本机已安装并登录至少 1 个受支持 CLI（Claude Code、Codex、Kimi Code、DSH），选定主执行与审阅分工，并通过 1A 交接、1B 导入目录或 1C 空白新建进入项目。',
    lookAtRegion: '左栏顶部项目入口、左下角多智能体 CLI 池胶囊和右侧顶部的准备提醒',
    whyLookHere: 'Studio 本身不托管 API Key，先确认受支持 CLI 就绪并选好项目，后续追问、改稿与审阅才能一路畅通',
    expectedSignal: '探查到可用 CLI 后左下角胶囊转为健康绿态，主执行者与独立审阅者分工清晰可见；若无可用 CLI 则展示安装引导',
    expectation: '启动只做零网络本地探查，不出现 API Key 绑定框；无可用 CLI 时提供明确安装步骤，不会静默卡死。',
    actionSummary: '点击左下角引擎胶囊核对可用 CLI 并选定主审分工，再从左栏顶部切入现有目录、接管外部原型或新建空白项目',
    persistenceNote: '你的 CLI 主审偏好、隐私档位与最近项目列表保存在本机工作台配置目录中，刷新或重开页面自动恢复。',
  },
  {
    stepId: 'J9-S03-guide-manual-drawer',
    stepNumber: 2,
    journeyId: 'J9',
    chapterId: 'prep',
    chapterBadge: '准备篇',
    chapterTitle: '准备篇：安装、多智能体池与带入项目',
    moduleId: 'guide',
    moduleLabel: '操作手册抽屉',
    title: '随时打开操作手册：带标注图解与无图文字模式',
    intent: '随时点击右上角「手册」查看与顶栏五步一一对应的图文指南；即使尚未生成离线截图，也能完整阅读纯文字步骤说明。',
    lookAtRegion: '手册顶部的图文步骤快览区与下方的分阶段章节说明',
    whyLookHere: '遇到不熟悉的按钮、门禁规则或状态符号时不用切出工作台，按 Escape 键可随时回到刚才的页面',
    expectedSignal: '已生成配图时会展示带标注编号的高清大图并支持点击放大；暂无配图时自动平滑降级为纯文字指引卡片',
    expectation: '无论仓外配图目录是否存在，手册抽屉都能零报错正常打开，且返回工作台后不丢失当前编辑进度。',
    actionSummary: '点击顶栏右上角「手册」浏览各阶段图解与步骤说明，点击任意配图可放大查看，按 Escape 返回工作台',
    persistenceNote: '手册正文与程序源码单一真源同步更新，离线截图单独存放在本机交付目录，不写入业务代码仓。',
  },
  {
    stepId: 'J2-S01-clarify-workbench',
    stepNumber: 3,
    journeyId: 'J2',
    chapterId: 'step-1',
    chapterBadge: '第 1 步',
    chapterTitle: '第 1 步：构想与对话',
    moduleId: 'dialogue',
    moduleLabel: '① 构想与对话',
    title: '通过 `grill-me` 动态单题追问与人话拍板理清边界',
    intent: '告别 4 格静态手填表单，由智能体每次只追问 1 个关键问题，结合只读四维体检条（C1 至 C4）与人话拍板卡敲定业务边界与红线数值。',
    lookAtRegion: '顶部的只读四维体检条、中央实时对话流与拍板卡，以及左侧可续聊会话列表',
    whyLookHere: '一眼看清 C1 本体边界、C2 输入事实、C3 成功判据、C4 执行方法与红线还差哪项；改动前序范围时后续维度会自动提醒复核',
    expectedSignal: '逐题点选快捷选项或回复后，四维体检条依次收敛，经你在人话拍板卡签字确认后全部亮起 ✓ 并锁定红线数值',
    expectation: '模型只能提出待确认提议，无法越权替你签字；你亲手修改的金额、天数等红线数值受防篡改锁保护。',
    actionSummary: '在对话流中直接回答单题追问或点选快捷选项，核对四维结论无误后在拍板卡点击确认放行',
    persistenceNote: '四维澄清状态独立持久化，不寄存于单条会话文件；新建或分叉多条会话不会令澄清进度归零。',
  },
  {
    stepId: 'J3-S01-sheet-redaction-and-preview',
    stepNumber: 4,
    journeyId: 'J3',
    chapterId: 'step-1',
    chapterBadge: '第 1 步',
    chapterTitle: '第 1 步：构想与对话',
    moduleId: 'dialogue',
    moduleLabel: '① 构想与对话',
    title: '用 `@真实文件` 导入样表：零字节防泄密与分页看大表',
    intent: '挂载本地业务样表时先选表再读取，发往外部公网模型前自动拦下敏感列改用仿真替身，并在中央抽屉流畅翻看大表格。',
    lookAtRegion: '中央文件预览抽屉与右侧始终常驻的阶段体检栏',
    whyLookHere: '未勾选的表零字节不读取，大表格和网页预览都在中央主舞台内联展开，绝不遮挡右侧整体进度',
    expectedSignal: '检测到敏感列时弹出脱敏提示并展示替身预览，点击「跳至末行」可快速直达表格末尾',
    expectation: '敏感原表始终留在本机，外发上下文与本地日志都不会泄露真实敏感数值，翻页浏览不卡顿。',
    actionSummary: '在文件列表勾选目标工作表并确认脱敏策略，在中央预览区切换页码或跳至末行核对数据结构',
    persistenceNote: '原始业务样表保持只读留存本地，工作台仅保存脱敏后的结构摘要与浏览记录。',
  },
  {
    stepId: 'J5-S01-slices-exec-drawer',
    stepNumber: 5,
    journeyId: 'J5',
    chapterId: 'step-2',
    chapterBadge: '第 2 步',
    chapterTitle: '第 2 步：需求与设计',
    moduleId: 'requirements',
    moduleLabel: '② 需求清单',
    title: '点开需求与切片详情探讨修订，审阅意见原地拉起改稿',
    intent: '点开需求清单或二维切片看板中的任意条目查看主从详情，直接与智能体探讨影响面，或在审阅文档时原地派发异步修订并核验内联 Diff。',
    lookAtRegion: '需求主从详情面板、审阅批注栏与会话内按制品分组的 Diff 卡片',
    whyLookHere: '不用再手动复制粘贴 Markdown 提示词到外部窗口；改完后条目自动回流至「审阅中」等你确认采纳或 CAS 放弃',
    expectedSignal: '附意见点「需修改」后自动拉起智能体修订，落盘后呈现结构化 Diff 卡片，点击确认采纳即可消除待确认态',
    expectation: '不同仓库的审阅记录彼此独立；如果放弃修订前文件已被后续修改，CAS 校验会自动拒止防止误覆盖。',
    actionSummary: '点击需求行或切片格子展开详情并拉起探讨或修订，核对 Diff 后点确认采纳或按需放弃修订',
    persistenceNote: '批注、审阅结论与落盘前像均保存在工作台本地运行目录，刷新页面或重启服务后仍可恢复核对。',
  },
  {
    stepId: 'J6-S01-graph-archify-and-sse',
    stepNumber: 6,
    journeyId: 'J6',
    chapterId: 'step-2',
    chapterBadge: '第 2 步',
    chapterTitle: '第 2 步：需求与设计',
    moduleId: 'graph',
    moduleLabel: '② 制品图谱',
    title: '折叠工程目录树、全局关系图谱与文件改动实时感知',
    intent: '按 `Artifact Graph` 工程分层（默认展开不超过 1 组）浏览项目结构，用关系图谱与嵌入式流程图理清上下游脉络，本地源文件变动时实时提醒复核。',
    lookAtRegion: '左侧折叠工程目录树、中央固定坐标图谱画布和右侧双层体检栏',
    whyLookHere: '点选任意节点既能在右侧对照正文并发起智能体探讨，又不会打乱全图坐标；磁盘文件改动无需手动刷新即可告警',
    expectedSignal: '目录树默认清爽折叠，切换即可内嵌查看业务逻辑图；本地规则文件改动后右侧相关阶段立即变为 ◉ 待复核',
    expectation: '整页保持单画布清爽浏览，不会退回全展开平铺文件墙，派生文件与原制度文件受到写集保护。',
    actionSummary: '在制品图谱页按分组展开目录或点选图谱节点对照正文，切换业务逻辑图预览并观察改动后的右侧提醒',
    persistenceNote: '视图缩放、分栏比例与浏览定位仅作本地界面展示，不会改动受管仓库里的源码或文档。',
  },
  {
    stepId: 'J8-S01-orchestration-desktop',
    stepNumber: 7,
    journeyId: 'J8',
    chapterId: 'step-3',
    chapterBadge: '第 3 步',
    chapterTitle: '第 3 步：开发与任务',
    moduleId: 'orchestration',
    moduleLabel: '③ 开发与任务',
    title: '单仓写租约排队、实时流式观战与外部 IDE 编队监控',
    intent: '在同仓写租约保护下实时观战智能体开发与 Token 消耗，按需换宿主带摘要分叉做异构独立审阅，并统一查看或接管外部 IDE 里的会话编队。',
    lookAtRegion: '中央实时会话与任务推进树、外部 IDE 会话编队池以及右侧编排体检栏',
    whyLookHere: '同仓并发写自动排队、进程退出即释锁，中止轮照常出 Diff；外部 IDE 轨迹专属收口于此，不混入左栏 Studio 会话',
    expectedSignal: '点选任务高亮关联会话，可人工固定归属或一键接管为 Studio 会话；换宿主时派生带摘要的新分支，单宿主则如实提示同模型自审',
    expectation: '界面只展示本机扫描到的真实任务与会话记录，单宿主自审绝不冒充正式异构独立审阅。',
    actionSummary: '查看任务推进树与实时会话流，按需触发换宿主分叉或展开外部编队池点击固定与接管',
    persistenceNote: '会话转录、人工固定关系与事务前像均持久化在工作台本地运行目录，重启后仍可续聊或追溯。',
  },
  {
    stepId: 'J8-S02-embed-mobile',
    stepNumber: 8,
    journeyId: 'J8',
    chapterId: 'step-3',
    chapterBadge: '第 3 步',
    chapterTitle: '第 3 步：开发与任务',
    moduleId: 'embed',
    moduleLabel: 'IDE 窄栏遥控',
    title: '在编辑器窄侧栏里精简盯控任务进度与告警',
    intent: '在 IDE 侧边栏等较窄窗口嵌入工作台时，界面自动收起宽屏多栏，只保留紧凑的五阶段胶囊与实时告警待办。',
    lookAtRegion: '顶部的紧凑五阶段小胶囊和下方的实时任务与告警清单',
    whyLookHere: '写代码时不用频繁切浏览器，在窄侧栏里不用横向拖动就能盯住最关键的返工和阻塞提醒',
    expectedSignal: '左栏自动隐藏，单栏紧凑显示五个阶段胶囊和微任务清单，整个面板不出现横向滚动条',
    expectation: '窄窗口排版整齐不拥挤，点击任意告警即可查看详情并与桌面端保持同一份实时状态。',
    actionSummary: '在窄栏视口下观察顶部五个阶段状态胶囊，浏览下方关联的待办任务与阻塞提醒',
    persistenceNote: '窄栏模式与宽屏桌面工作台共享同一本地服务状态，切回宽屏立刻恢复完整四区布局。',
  },
  {
    stepId: 'J4-S01-blind-eval-and-threshold',
    stepNumber: 9,
    journeyId: 'J4',
    chapterId: 'step-4',
    chapterBadge: '第 4 步',
    chapterTitle: '第 4 步：测试与盲测',
    moduleId: 'dialogue',
    moduleLabel: '④ 测试与盲测',
    title: '单源 `eval-vault` 无小抄人工盲测与数值门槛定标',
    intent: '录入典型业务样例并标出期望结论（放行或拦截），补齐金额、天数等关键数值门槛，在不看规则小抄的情况下校验规则准确度。',
    lookAtRegion: '中央盲测检验区与数值门槛补充弹窗',
    whyLookHere: '用真实业务题库和临界样例替你把关，避免规则只在理想样例上“自说自话”通过',
    expectedSignal: '补齐门槛并运行盲测后逐条展示命中得分，全部判对时右侧盲测核验节点亮起 ✓',
    expectation: '缺少数值门槛时会明确提醒补齐，存在未命中样例或待确认改动时无法跳过盲测放行。',
    actionSummary: '添加业务样例并选择期望结论，按提示补齐门槛数字与单位后点击运行盲测检验',
    persistenceNote: '盲测题库、同事退回加锁样本与历次校验成绩统一沉淀在本地单源 `eval-vault` 中。',
  },
  {
    stepId: 'J7-S01-tests-smoke-and-draft',
    stepNumber: 10,
    journeyId: 'J7',
    chapterId: 'step-4',
    chapterBadge: '第 4 步',
    chapterTitle: '第 4 步：测试与盲测',
    moduleId: 'tests',
    moduleLabel: '④ 测试与盲测',
    title: '点开测试用例分析补修，一键跑通冒烟与三真值门禁',
    intent: '点击测试方案中的任意用例查看详情并拉起智能体分析或补修，一键运行冒烟与全量测试，确认审阅、测试、盲测与已确认采纳全部达标。',
    lookAtRegion: '可点开的测试用例列表、实时日志终端和右侧「④ 测试与盲测」进度',
    whyLookHere: '一眼分清当前跑的是线上版还是草稿版，只有三真值检查全绿且无 `pending_confirm` 阻断时才放行发布',
    expectedSignal: '运行冒烟集后终端显示退出码 0 且状态转绿，测试行可展开详情并原地发起分析或补修',
    expectation: '未跑完全量测试、源文件改后未重测或仍有未确认采纳的改动时，发布按钮保持锁定。',
    actionSummary: '在测试页签点击「▶ 运行冒烟集」观察实时日志，点开任意用例行可排查失败或请智能体补修',
    persistenceNote: '测试运行日志与通过回执保存在工作台本地运行目录，不在项目源码里留下临时杂文件。',
  },
  {
    stepId: 'J7-S02-release-v2-dual-track',
    stepNumber: 11,
    journeyId: 'J7',
    chapterId: 'step-5',
    chapterBadge: '第 5 步',
    chapterTitle: '第 5 步：试用与发布',
    moduleId: 'release',
    moduleLabel: '⑤ 试用与发布',
    title: '双轨并行：线上 `v1` 稳跑、`v2` 固定路径草稿试改与 `runtimeLlm` 声明',
    intent: '上线后再改规则时在固定路径的 `v2` 隔离草稿工作树里安心演进，显式核验 `runtimeLlm` 边界，等门禁全绿再切换为新正式版。',
    lookAtRegion: '中央的正式版与草稿对比面板、`runtimeLlm` 声明区，以及右侧顶部线上稳定徽章',
    whyLookHere: '草稿路径恒定保证多轮续聊不断链，改坏随时放弃草稿且丝毫不影响同事正在用的线上正式版',
    expectedSignal: '右侧清楚标明线上正式版稳定运行与当前草稿轨道状态；声明 `runtimeLlm` 并通过三真值门禁后可平滑升级',
    expectation: '纯脚本资产声明 `none` 零模型依赖，需推理资产声明 `required` 并依托本机受支持 CLI；放弃草稿不影响线上快照。',
    actionSummary: '在发布页核对 `runtimeLlm` 声明与草稿轨状态，全部达标后点击发布升级，或点「放弃草稿」安全撤回',
    persistenceNote: '每个历史正式版都保留完整不可变快照以支持版本回退，草稿工作树与正式版数据彻底隔离。',
  },
  {
    stepId: 'J9-S02-lifecycle-matrix',
    stepNumber: 12,
    journeyId: 'J9',
    chapterId: 'step-5',
    chapterBadge: '第 5 步',
    chapterTitle: '第 5 步：试用与发布',
    moduleId: 'lifecycle',
    moduleLabel: '全生态横展矩阵',
    title: '多仓治理总表：一眼对比所有子项目成熟度',
    intent: '当你负责一整套业务域关联仓库时，在全生态横展矩阵总表里横向对比各子仓在不同阶段的成熟度并按关键词快速检索。',
    lookAtRegion: '中央的全生态横展能力矩阵表和右侧整体进度栏',
    whyLookHere: '不用逐个点开几十个子项目翻找，在一张总表里就能定位哪些能力还没补齐或存在漂移',
    expectedSignal: '各仓库按环层分组展示成熟度徽章，在检索框输入关键词后表格立即就地过滤出匹配项',
    expectation: '仅在具备多仓治理清单或开发者模式下显露此页签，普通单仓项目自动隐藏不打扰日常使用。',
    actionSummary: '切换到「全生态横展矩阵」页签，在检索框输入关键词筛选要核对的仓库或能力项',
    persistenceNote: '矩阵视图全程只读汇总，不会修改任何子仓库的源码、配置或版本锁。',
  },
  {
    stepId: 'J9-S01-colleague-daily-release',
    stepNumber: 13,
    journeyId: 'J9',
    chapterId: 'colleague',
    chapterBadge: '同事端',
    chapterTitle: '同事端：纯净运行与异常退回',
    moduleId: 'release',
    moduleLabel: '同事纯净运行台',
    title: '分享给业务同事：纯净只读运行台与 `#RET` 异常退回队列',
    intent: '业务同事打开后进入物理隔离的纯净运行台，隐藏全部多智能体池与研发编辑控件，专注核对业务结果、签字放行或提交异常退回。',
    lookAtRegion: '顶部的只读安全提示条、中央日常核验操作区与异常退回表单',
    whyLookHere: '同事拿来就能放心干活、绝不会误改规则；发现错题或特例时提交的退回单会进入多条 `#RET` 队列不互相覆盖',
    expectedSignal: '研发页签、会话列表与修改按钮全部隐藏，签字放行与异常退回顺畅生效；作者端收到退回单后对应阶段立刻转为 ◉ 并可一键拉起修复',
    expectation: '只读消费模式下严禁修改规则或越权发布，每条退回样本都会联动作者端规则修订与盲测题库加锁。',
    actionSummary: '在日常运行视图中核对任务结果并点击签字放行，发现问题时填写原因提交异常退回',
    persistenceNote: '同事的签字放行记录与多条 `#RET` 退回队列安全落盘，作者打开工作台即可按队列逐条处理。',
  },
]);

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
    '工作台以「左栏选项目与续聊会话、中间做操作、右侧看准出体检」组织主流程。操作每一步时，先看右侧状态确认当前所处阶段，再在中央主舞台完成对话、核对或运行，最后确认右侧对应体检项亮起 ✓。',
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
    '  reviewing --> changes_requested: 附批注/备注后点击「需修改」并派发智能体修订',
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
    '# 一键在本机安装跨平台桌面应用入口（macOS 生成自签名免拦截 .app，Windows/Linux 生成快捷入口）',
    'npx skill-family-studio install-app --json',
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
    '多智能体 CLI 池与隐私档位识别：左下角引擎胶囊统一管理本机受支持 CLI（Claude Code、Codex、Kimi Code、DSH）的主审分工与隐私档位，绿牌代表公司内网私密模型（数据不出内网），黄牌代表外部公网模型（自动拦截敏感列改用仿真替身数字），无可用 CLI 时提供安装与登录引导，工作台不托管 API Key。',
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
