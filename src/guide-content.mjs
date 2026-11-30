// @feature STU002
// @feature STU006

export const STUDIO_GUIDE_MODEL = Object.freeze({
  title: 'Skill Family Studio 操作手册（零基础逐按钮指南）',
  subtitle: '不用背命令行、不用猜读取顺序——一个本地端口统一搞定跨仓需求对齐、故事优先审阅、多波次任务树与多智能体会话编队。',
  whyItExists: [
    '维护单个技能族仓库，或协作管理“1 个高阶规划仓 + 多个详设子仓”时，审阅与盯控通常需要理清四件事。第一是上百份制品该按什么顺序阅读；第二是每条需求仅完成拆派，还是已补齐代码与测试验证；第三是长程任务推进到了哪一步；第四是派出的多个子会话各自在执行什么。',
    'Skill Family Studio 在同一本地回环端口（默认 `127.0.0.1:57630`）内提供完整视图。左上角通过「当前项目：」切换仓库，可点击「＋ 添加本地项目」接入新仓库，或点击「✎ 说明与来源」核对并覆写项目简介。中部并列「🚀 引导向导」「🧭 全周期协同」「📝 审阅与对齐」「🕸️ 制品图谱」「⚡ 运行监控」五大业务页签，右上角提供「✨ 模板新建」、「审阅进度：」与「导出 ▾」胶囊、「⚡ 执行抽屉」、「📖 手册」和「🌓 外观」。所有批注、结论、项目覆写与沙箱试跑记录统一保存在本地 `.skill-family-studio/` 目录，不修改受审仓库受 Git 跟踪的文件。',
  ],
  conversationalStart: {
    title: '一、零门槛开启：直接对智能体说一句话即可',
    intro: '你不需要记住任何启动参数，也不用先写配置文件。在正在工作的项目目录里，直接对你的编程智能体（如 Antigravity / Claude Code / Codex）说出意图即可：',
    samplePrompts: [
      { intent: '想看全盘结构或开始审阅', say: '“打开工作台，带我看下这个项目的设计。”' },
      { intent: '想核对需求拆分与实现对齐', say: '“打开逐项审阅，帮我核对需求进展和代码锁有没有漂移。”' },
      { intent: '想盯长程任务和多智能体协作', say: '“打开运行监控，看看任务推进树和派出去的子会话跑到哪一步了。”' },
    ],
    behindTheScenes: [
      '第一步（静默体检）：智能体先运行只读探针 `inspect-setup`，自动识别当前目录属于单技能族仓、高阶规划仓、详设子仓还是多仓父目录，并检查是否已绑定上下游仓库或存在活跃运行记录。',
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
      howItWorks: '系统自动读取本仓 `artifact-graph.config.yaml` 与标准 `artifacts/` 目录，不混入父目录其他项目。进入「📝 审阅与对齐」第 ① 步可先体检核心源码与 `SKILL.md` 是否已被版本锁认领，再点「下一步：开始逐篇审阅正文 →」进入正文签收。',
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
          detail: '点击左上角「当前项目：」展开下拉列表，可用「输入仓库名、分组或说明过滤…」筛选项目，或点击「＋ 添加本地项目」接入新仓库。点击「✎ 说明与来源」可核对项目简介来源并保存自定义说明，点空白处或按 Escape 即可收起。',
          actionId: 'open-repo-switcher',
          actionLabel: '打开项目切换器 ▾',
        },
        {
          step: 2,
          title: '核对「① 核对需求与代码对齐」',
          detail: '进入「📝 审阅与对齐」，顶部依次排列「① 核对需求与代码对齐」「② 按顺序逐篇审阅」「③ 导出验收结论」三步引导条。你可勾选「🔴 双向告警」筛选异常并点击下游胶囊跨仓跳转，核对无误后点击「下一步：开始逐篇审阅正文 →」进入第 ② 步。',
          actionId: 'go-tab-alignment',
          actionLabel: '查看需求对齐总览 →',
        },
        {
          step: 3,
          title: '在折叠目录树中按「① 用户故事 → ③ 需求总纲」批注签收',
          detail: '第 ② 步左栏可用「搜索标题、摘要或编号…」穿透筛选，点击「▶ 跳至下一项待审条目 →」会自动跳过底部的机器契约。阅读正文时可点「#章节批注」填写意见，再点「＋ 添加批注（自动转入审阅中）」（未提交内容标为「📝 草稿」）。确认无误后点击「✓ 通过并审下一项 →」完成签收。',
          actionId: 'start-guided-review',
          actionLabel: '开始逐篇批注签收 →',
        },
        {
          step: 4,
          title: '点击「③ 导出验收结论」完成交付',
          detail: '审阅完成后，点击「③ 导出验收结论」或顶栏「审阅进度：」旁的「导出 ▾」拉起导出抽屉。抽屉内支持「📋 一键复制 Markdown 验收单」、「⬇ 下载 Markdown 验收单」与「⬇ 下载 JSON 台账」，完成后点「关闭 ✕」或按 Escape 退出。',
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
          title: '在「🕸️ 制品图谱」看全局依赖与嵌入式业务逻辑图',
          detail: '点击「制品依赖图谱」查看六层依赖关系，可使用「仅看上下游关联子图」、「重置视角」与「全屏画布」（全屏下可点「退出全屏」或「退出全屏对照右侧正文 →」）。切换到「Archify 业务逻辑图」可内嵌缩放浏览流程图，点击节点直跳右侧章节。',
          actionId: 'go-tab-graph',
          actionLabel: '打开宽屏制品图谱 →',
        },
        {
          step: 2,
          title: '检查代码锁认领与双向漂移',
          detail: '进入「📝 审阅与对齐」第 ① 步，重点排查 `UNALLOCATED_ACTIVE_DEMAND`、`UPSTREAM_DESIGN_CHANGED` 与 `DOWNSTREAM_DESIGN_EVOLVED` 跨仓告警。同时核对下方单仓内部体检是否存在 `UNCLAIMED_IMPLEMENTATION_ENTRY`，悬停表头「ⓘ」可查看具体说明。',
          actionId: 'go-tab-alignment',
          actionLabel: '核对代码锁认领体检 →',
        },
        {
          step: 3,
          title: '跨仓对照正文并核对同源 JSON 契约',
          detail: '点击总览表下游胶囊或子仓正文顶部的上游链接，即可跨仓对照原文。核对字段约束时，可点击「🗂️ 查看对应的结构化数据契约」或「📖 切换到对应的人读版 Markdown 文档」，并在「📊 结构化可读摘要」与「{ } 原始源码」之间自由切换。',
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
          title: '在双栏主从视图「🌳 任务推进树」查看活跃与历史执行计划',
          detail: '进入「⚡ 运行监控」后，左侧「🌳 执行计划清单」支持「搜索计划标题、摘要或仓库…」。右侧展开进度条，支持切换「全部任务树」、「仅看未完成」与「聚焦当前活跃链路」。若当前仓无记录而工作区其他仓已有任务，可一键展开全工作区任务或跳往最近活跃仓库。',
          actionId: 'go-tab-runtime',
          actionLabel: '打开任务推进树 →',
        },
        {
          step: 2,
          title: '看「🛰️ 智能体会话编队」双栏掌握多智能体协同全貌',
          detail: '切换到「🛰️ 智能体会话编队」，左栏「🛰️ 会话编队」支持「筛选编队标题、摘要或仓库…」与「↻ 刷新日志」。点选会话后，右栏支持「已锁定会话：」过滤、「搜索会话…」以及按「最早」或「最新」定位，底部事件检查器支持切换「原文」、「Markdown」与「📋 复制」。',
          actionId: 'go-tab-fleet',
          actionLabel: '打开会话编队面板 →',
        },
        {
          step: 3,
          title: '看到「🟢 无卡死」可放心跳过「🩺 异常排障」',
          detail: '子页签自带实时健康灯，「🩺 异常排障」显示「🟢 无卡死」时代表运行正常，平时无需点开。仅当出现告警时再点入排查超时排他文件锁与状态哈希链；点击「▶ 运行隔离沙箱演练」可体验观测流程，持锁时点「🔓 释放沙箱锁」即可解除。',
          actionId: 'go-tab-diag',
          actionLabel: '打开底层排障诊断 →',
        },
      ],
    },
  ],
  perPageAnatomy: [
    {
      page: '全局顶栏（所有页面固定可见）',
      when: '无论处于哪个页签，随时切换仓库、查看角色与版本锁状态、导出验收单或翻阅操作手册。',
      actionId: 'open-repo-switcher',
      actionLabel: '打开项目切换器 ▾',
      areas: [
        '左侧项目区：「当前项目：」切换器（含「输入仓库名、分组或说明过滤…」、「✨ 模板新建」、「＋ 添加本地项目」与「✎ 说明与来源」），紧邻角色徽章与版本锁状态徽章。',
        '居中主导航：「🚀 引导向导」「🧭 全周期协同」「📝 审阅与对齐」「🕸️ 制品图谱」「⚡ 运行监控」五大业务页签。',
        '右侧工具区：「审阅进度：」与「导出 ▾」抽屉按钮、「⚡ 执行抽屉」开关、「📖 手册」开关与「🌓 外观」主题切换（「✨ 模板新建」同时提供在「🧭 全周期协同」向导区）。',
      ],
    },
    {
      page: '🧭 全周期协同与 ✨ 模板新建向导（里程碑、编排蓝图与标准建项）',
      when: '从零创建符合工程与许可证规范的新技能族项目，或检查多会话编排蓝图是否具备独立审阅与人工确认门禁时使用。',
      actionId: 'go-tab-lifecycle',
      actionLabel: '前往全周期协同 →',
      areas: [
        '多会话编排蓝图画布：用受限枚举配置协调、执行、独立审阅与受控写入节点，实时校验连通性、防自审规则与人工确认门禁，并生成 `blueprintRef` 摘要。',
        '✨ 模板新建向导：选择起步蓝图与许可画像后，先零写入预演完整拟写文件清单与 `planDigest`，勾选人工确认后再在空目录原子生成项目并挂载进工作台。',
      ],
    },
    {
      page: '🕸️ 制品图谱页（全局结构与关系视图）',
      when: '初次熟悉项目架构、核对需求到场景与测试的连线，或对照嵌入式业务逻辑图阅读正文时使用。',
      actionId: 'go-tab-graph',
      actionLabel: '前往制品图谱 →',
      areas: [
        '工具栏左区：切换「制品依赖图谱」与「Archify 业务逻辑图」，或点击「▶ 开始按推荐顺序审阅」。',
        '工具栏右区：提供「仅看上下游关联子图」、平滑缩放、「重置视角」与「全屏画布」；全屏下可点击「退出全屏」或「退出全屏对照右侧正文 →」。',
        '固定坐标画布与右侧正文区：点选节点不改变全图坐标，全屏状态下按 Escape 可随时退回双栏对照视图。',
      ],
    },
    {
      page: '📝 审阅与对齐页（三步对齐与签收）',
      when: '核对跨仓需求拆分与代码双锁对齐、按阅读优先级逐篇批注并导出验收结论时使用。',
      actionId: 'go-tab-review',
      actionLabel: '前往审阅与对齐 →',
      areas: [
        '顶部三步引导条：串联「① 核对需求与代码对齐」、「② 按顺序逐篇审阅」与「③ 导出验收结论」，筛选 0 结果时提供「🔄 清空筛选条件」一键恢复。',
        '左栏六组折叠目录树：依次为「① 用户故事」「② 生命周期讲解」「③ 需求总纲」「④ 场景剧本」「⑤ 领域模型与架构设计」及「附：机器数据契约 (.json/.yaml · 自动跳过)」。',
        '右侧正文区：顶部提供「✓ 通过并审下一项 →」、「📖 切换到对应的人读版 Markdown 文档」、「🗂️ 查看对应的结构化数据契约」及「📊 结构化可读摘要」与「{ } 原始源码」切换。',
        '底部停靠批注栏：提供「审阅签收」状态区（「🟢 标为已通过」「🔵 标为审阅中」「🟠 需修改」「🟣 暂缓」「⚪ 重置待审」与「审阅结论备注」），批注支持「标为已解决」、「重新打开」、「删除」及「撤销并回到该篇」。',
      ],
    },
    {
      page: '⚡ 运行监控页（健康灯与空态分流观测台）',
      when: '实时盯控长程任务推进树、追踪多智能体会话委派、运行最小样例沙箱试跑或排查超时文件锁时使用。',
      actionId: 'go-tab-runtime',
      actionLabel: '前往运行监控 →',
      areas: [
        '双层监控工具栏：顶层含「🌳 任务推进树」、「🛰️ 智能体会话编队」、「🩺 异常排障」、「SSE 实时同步」与「▶ 运行隔离沙箱演练」（持锁时显示「🔓 释放沙箱锁」）。',
        '范围与挂载栏：次层切换「聚焦当前项目」或「全工作区监控源聚合」，支持「+ 挂载运行源」，并对自定义监控源提供「✏️ 编辑」与「🗑️ 移除」。',
        '🌳 任务推进树与 🧪 最小样例试跑：任务树左栏为「🌳 执行计划清单」，右栏支持「全部任务树 / 仅看未完成 / 聚焦当前活跃链路」。试跑视图在禁网临时沙箱执行样例并核对 `SessionTraceBundle` 反伪造结论。',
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
      badge: '⚪ 待审阅',
      trigger: '尚未添加未解决批注且无终态结论，或点击「⚪ 重置待审」清除旧结论（若仍有未解决批注则保留为审阅中）。',
      meaning: '表示这篇制品尚未进入实质审阅，会排在待审引导队列最前面。',
    },
    {
      code: 'reviewing',
      badge: '🔵 审阅中',
      trigger: '新增至少 1 条未解决批注时自动点亮，或手动点击「🔵 标为审阅中」作为阅读书签。',
      meaning: '表示审阅者正在边读边记问题；当所有批注解决或删除且无终态结论时，会自动回到「⚪ 待审阅」。',
    },
    {
      code: 'changes_requested',
      badge: '🟠 需修改',
      trigger: '附带至少 1 条未解决批注或填写结论备注后，点击「🟠 需修改」提交（全空时自动拦截防误触）。',
      meaning: '明确要求作者按批注返工修订，导出验收单时归入待整改项。',
    },
    {
      code: 'approved / deferred',
      badge: '🟢 已通过 / 🟣 暂缓',
      trigger: '点击「🟢 标为已通过」（或「✓ 通过并审下一项 →」，支持「撤销并回到该篇」）完成签收，或点击「🟣 暂缓」留待后续轮次。',
      meaning: '当前轮次已有明确结论，自动引导队列会跳过该篇并定位下一篇待审条目。',
    },
  ],
  shortcutsAndGuards: [
    { key: 'Cmd / Ctrl + K（⌘K）', desc: '全局快速聚焦当前页签的主搜索框；若当前页无搜索框，则自动展开左上角项目切换器并聚焦过滤框。' },
    { key: 'Cmd / Ctrl + ,（⌘,）', desc: '呼出或收起右上角「环境胶囊」面板，无需重启窗口即可热切换工作目录、新建空白技能、切换智能体引擎或只读锁。' },
    { key: 'Cmd / Ctrl + E（⌘E）', desc: '在「新手专注模式（单主线 5 步向导）」与「架构师全景模式（5 页签工程治理台）」之间无损切换。' },
    { key: 'Escape', desc: '按优先级依次关闭解释气泡、环境胶囊面板、「⚡ 执行抽屉」、「添加项目 / 说明与来源」弹窗、「+ 挂载运行源」弹窗、导出抽屉、项目下拉菜单或图谱全屏视图。' },
    { key: 'Enter（审阅结论备注框内）', desc: '立即保存备注与当前结论；若批注输入框仍有未提交草稿，会一并自动保全落盘。' },
    { key: '跨跳转草稿自动暂存（📝 草稿）', desc: '批注框或备注框内未提交的文字会按仓库与条目实时暂存，切篇、切页签或切仓后再回来会自动还原。' },
    { key: 'Ctrl / Cmd + 滚轮 & 重置视角（DAG 图谱）', desc: '在 40%～240% 范围内平滑缩放图谱画布，点击「重置视角」可一键复位缩放比例与拖拽位移。' },
    { key: '0 匹配快速恢复（🔄 清空筛选条件）', desc: '对齐表、审阅目录树、任务树与事件检查在筛选出 0 条结果时，均就地提供「🔄 清空筛选条件」一键恢复。' },
    { key: '批注防丢字、空退回拦截与全状态撤销', desc: '点「🟠 需修改」前须有批注或备注；点「⚪ 重置待审」时若有未解决批注会弹出提示条说明原因并保持审阅中，签收后 5 秒内可撤销。' },
  ],
  faq: [
    {
      q: '为什么项目下拉框里默认只显示当前这一个仓库？怎样同时查看多个关联仓库？',
      a: '在无上下游绑定的独立单仓启动时，智能体默认传入 `--scan-roots none` 只聚焦当前仓库，避免混入同级目录中的无关项目。需要同时审阅多个仓库时，可在下拉框点击「＋ 添加本地项目」，或让智能体生成 `.studio-workspace.json`。',
    },
    {
      q: '点击图谱节点或切换审阅条目时，画布位置、滚动进度和未提交草稿如何保持？',
      a: '图谱采用固定坐标布局，点选节点只高亮关联连线并在右侧加载正文，节点位置不变。审阅页切换条目时会保留左栏滚动位置，未提交的批注和备注草稿也会自动暂存。',
    },
    {
      q: '列表最下面「附：机器数据契约 (.json/.yaml · 自动跳过)」是什么？审阅时一定要一个个点开吗？',
      a: '它们是供自动化脚本与门禁校验读取的结构化数据契约，自动审阅动线会默认跳过它们，优先带你读完人读文稿。需要核对字段细节时点开即可查看「📊 结构化可读摘要」或「{ } 原始源码」，并可一键切回对应的人读文档。',
    },
    {
      q: '日常监督长程任务时，「🩺 异常排障」里的文件锁与哈希链什么时候才需要看？',
      a: '平时看进度只需查看「🌳 任务推进树」和「🛰️ 智能体会话编队」，只要排障页签亮着「🟢 无卡死」就无需点入。只有出现告警或怀疑排他写锁未释放时再点开排查，演练锁也可直接在右上角点击「🔓 释放沙箱锁」解除。',
    },
    {
      q: '我在界面里点「🟢 标为已通过」或记了好多批注，会不会弄脏受审项目的 Git 工作区？',
      a: '不会。所有审阅结论和批注都统一存放在工作台启动根目录的 `.skill-family-studio/reviews.json` 中，受审仓库完全保持只读、零写入。',
    },
  ],
});

export function renderUserGuideMarkdown() {
  const m = STUDIO_GUIDE_MODEL;
  const lines = [
    `# ${m.title}`,
    '',
    `> ${m.subtitle}`,
    '',
    '## 一、这款工具解决什么问题',
    '',
    ...m.whyItExists.flatMap(p => [p, '']),
    `## ${m.conversationalStart.title.replace(/^一、/, '二、')}`,
    '',
    m.conversationalStart.intro,
    '',
    '| 你的目的 | 对智能体说的一句话示例 |',
    '| --- | --- |',
    ...m.conversationalStart.samplePrompts.map(s => `| ${s.intent} | ${s.say} |`),
    '',
    ...m.conversationalStart.behindTheScenes.map(step => `- ${step}`),
    '',
    '### 两种工作模式（由智能体自动适配或代配）',
    '',
  ];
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
  lines.push('## 三、按你的角色选一条操作路线', '');
  for (const r of m.roleRoutes) {
    lines.push(`### ${r.roleTitle}`, '', `> ${r.when}`, '');
    for (const s of r.steps) {
      lines.push(`${s.step}. **${s.title}**：${s.detail}`);
    }
    lines.push('');
  }
  lines.push('## 四、逐页界面全拆解（每个区域是什么、什么时候看、怎么用）', '');
  for (const p of m.perPageAnatomy) {
    lines.push(`### ${p.page}`, '', `- **什么时候看这里**：${p.when}`, ...p.areas.map(a => `- ${a}`), '');
  }
  lines.push(
    '## 五、状态流转图、三层双向互锁原理图与防呆速查',
    '',
    '### 1. 审阅五态流转图（自动感知与手动签收）',
    '',
    '```mermaid',
    'stateDiagram-v2',
    '  [*] --> pending: 初次进入',
    '  pending --> reviewing: 点「＋ 添加批注（自动转入审阅中）」',
    '  reviewing --> pending: 批注「标为已解决」/「删除」清空或点「⚪ 重置待审」',
    '  pending --> approved: 点击「🟢 标为已通过」',
    '  reviewing --> approved: 点击「✓ 通过并审下一项 →」',
    '  reviewing --> changes_requested: 附批注/备注后点击「🟠 需修改」',
    '  pending --> deferred: 点击「🟣 暂缓」',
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
    '## 六、高频疑问解答 FAQ',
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
    '# 只读探测当前仓库角色（单仓 / 高阶仓 / 详设子仓）与推荐启动参数',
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
