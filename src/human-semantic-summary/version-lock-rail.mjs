// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// 前后端共用版本锁右栏节点五态纯函数（零 Node 依赖，严禁使用 U+00B7）

/**
 * 依据仓库建链态与版本锁审计结果，按严格优先级推导右栏「跨仓版本锁」节点五态：
 * 1. 未建链（!isConfigured）-> pending
 * 2. 未建锁（!lockPresent）-> pending
 * 3. 审计异常（lockStatus === 'diagnostic'）-> rework
 * 4. 锁漂移（lockStatus === 'stale' || lockDrifted || issueCount > 0）-> rework
 * 5. 已对齐（lockStatus === 'fresh'，或旧测试夹具未提供 lockStatus 且 lockPresent && !lockDrifted）-> completed
 * 其余未知非空 lockStatus -> rework（版本锁待核实）
 */
export function deriveVersionLockRailNodeState({
  isConfigured = false,
  lockPresent = false,
  lockStatus = null,
  lockDrifted = false,
  issueCount = 0,
  isPortfolio = false,
} = {}) {
  const normalizedStatus = typeof lockStatus === 'string' && lockStatus.trim()
    ? lockStatus.trim().toLowerCase()
    : null;
  const numericIssues = Math.max(0, Number(issueCount) || 0);

  if (!isConfigured) {
    return {
      status: 'pending',
      label: '追溯锁未启用（待建链）',
      reason: '尚未初始化项目追溯配置',
      isFresh: false,
    };
  }
  if (!lockPresent || normalizedStatus === 'missing') {
    return {
      status: 'pending',
      label: '尚未生成追溯锁',
      reason: '尚未生成文档与代码追溯锁（traceability-version-lock.json）',
      isFresh: false,
    };
  }
  if (normalizedStatus === 'diagnostic') {
    return {
      status: 'rework',
      label: '追溯锁审计异常',
      reason: '追溯锁审计执行异常，请复核配置或重新刷新追溯锁',
      isFresh: false,
    };
  }
  if (normalizedStatus === 'stale' || Boolean(lockDrifted) || numericIssues > 0) {
    const count = Math.max(1, numericIssues);
    return {
      status: 'rework',
      label: `追溯锁待同步 (${count})`,
      reason: '文档或代码变更后追溯锁已过期，需刷新同步',
      isFresh: false,
    };
  }
  if (normalizedStatus === 'fresh' || normalizedStatus === null) {
    return {
      status: 'completed',
      label: isPortfolio ? '跨仓追溯锁已对齐' : '追溯锁已对齐',
      reason: null,
      isFresh: true,
    };
  }
  return {
    status: 'rework',
    label: '追溯锁待核实',
    reason: `追溯锁状态待核实 (${normalizedStatus})`,
    isFresh: false,
  };
}
