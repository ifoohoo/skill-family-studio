// @feature STU002
// @feature STU006

// 操作手册章节导航索引定义。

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
    chapterTitle: '第 2 步：方案设计',
    tabLabel: '② 方案设计',
    summary: '顶部二级栏并列「需求清单」「逐篇文档审阅」「拆分进度」「制品图谱」四张视图，通过三栏审阅、人工退回与可选智能体修订在本地闭环定稿。',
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
    chapterTitle: '第 4 步：测试与验证',
    tabLabel: '④ 测试与验证',
    summary: '运行自动化测试与真实样例验证，并守住审阅签收、测试通过与待确认修订三项准出门禁。',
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
