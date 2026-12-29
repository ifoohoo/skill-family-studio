// @feature STU002
// @feature STU006

// 操作手册章节导航索引定义。

export const STUDIO_MANUAL_CHAPTERS = Object.freeze([
  {
    chapterId: 'prep',
    chapterBadge: '准备篇',
    chapterTitle: '准备篇：安装、配置智能体与导入项目',
    tabLabel: '准备篇',
    summary: '安装并登录至少 1 个支持的本地命令行工具；工作台不保存、不托管 API Key，可直接从三种入口导入已有项目或新建项目。',
  },
  {
    chapterId: 'step-1',
    chapterBadge: '第 1 步',
    chapterTitle: '第 1 步：构想与对话',
    tabLabel: '① 构想与对话',
    summary: '用 @真实文件 或直接描述想法发起试做，通过 grill-me 一问一答确认需求边界，并在左栏随时切换和继续历史对话。',
  },
  {
    chapterId: 'step-2',
    chapterBadge: '第 2 步',
    chapterTitle: '第 2 步：方案设计',
    tabLabel: '② 方案设计',
    summary: '顶部提供「需求清单」「逐篇文档审阅」「拆分进度」「制品图谱」四个视图；支持三栏对照审阅、人工退回修改，也可按需让智能体协助修订并在本地定稿。',
  },
  {
    chapterId: 'step-3',
    chapterBadge: '第 3 步',
    chapterTitle: '第 3 步：开发与任务',
    tabLabel: '③ 开发与任务',
    summary: '按项目自动排队安全写入文件，实时查看执行进度与 Token 用量；支持带摘要切换其他智能体接力、换用不同模型独立审阅，并统一查看外部 IDE 任务。',
  },
  {
    chapterId: 'step-4',
    chapterBadge: '第 4 步',
    chapterTitle: '第 4 步：测试与验证',
    tabLabel: '④ 测试与验证',
    summary: '运行自动化测试与真实样例验证，确保审阅已签收、测试已通过、待确认修订已处理，完成三项发布前检查。',
  },
  {
    chapterId: 'step-5',
    chapterBadge: '第 5 步',
    chapterTitle: '第 5 步：试用与发布',
    tabLabel: '⑤ 试用与发布',
    summary: '采用线上正式版与开发版双路径，正式版稳定运行的同时可独立打磨新版；明确运行时的大模型调用范围，并通过纯净运行台与 #RET 退回队列串起完整流程。',
  },
  {
    chapterId: 'colleague',
    chapterBadge: '同事端',
    chapterTitle: '同事端：纯净运行与异常退回',
    tabLabel: '同事纯净运行台',
    summary: '与作者的研发视图彻底隔离，业务同事只需处理日常核验、签字放行与异常退回队列，不用接触智能体配置或开发术语。',
  },
]);
