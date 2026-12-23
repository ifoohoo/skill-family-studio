// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// 前后端共用版本锁右栏节点五态纯函数（零 Node 依赖，严禁使用 U+00B7）

import { createTranslator, getLocale } from '../i18n.mjs';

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
  locale = null,
} = {}) {
  const t = createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale())).t;
  const normalizedStatus = typeof lockStatus === 'string' && lockStatus.trim()
    ? lockStatus.trim().toLowerCase()
    : null;
  const numericIssues = Math.max(0, Number(issueCount) || 0);

  if (!isConfigured) {
    return {
      status: 'pending',
      label: t('semantics.trace_lock_disabled'),
      reason: t('semantics.not_yet_initialize_project_trace_config'),
      i18nKey: 'semantics.trace_lock_disabled',
      i18nParams: {},
      reasonI18nKey: 'semantics.not_yet_initialize_project_trace_config',
      reasonI18nParams: {},
      isFresh: false,
    };
  }
  if (!lockPresent || normalizedStatus === 'missing') {
    return {
      status: 'pending',
      label: t('semantics.not_yet_generate_trace_lock'),
      reason: t('semantics.not_yet_generate_doc_and_code_trace_lock_traceability_version_lock_json'),
      i18nKey: 'semantics.not_yet_generate_trace_lock',
      i18nParams: {},
      reasonI18nKey: 'semantics.not_yet_generate_doc_and_code_trace_lock_traceability_version_lock_json',
      reasonI18nParams: {},
      isFresh: false,
    };
  }
  if (normalizedStatus === 'diagnostic') {
    return {
      status: 'rework',
      label: t('semantics.trace_lock_audit_error'),
      reason: t('semantics.trace_lock_audit_exec_error_review_config_refresh_trace_lock'),
      i18nKey: 'semantics.trace_lock_audit_error',
      i18nParams: {},
      reasonI18nKey: 'semantics.trace_lock_audit_exec_error_review_config_refresh_trace_lock',
      reasonI18nParams: {},
      isFresh: false,
    };
  }
  if (normalizedStatus === 'stale' || Boolean(lockDrifted) || numericIssues > 0) {
    const count = Math.max(1, numericIssues);
    return {
      status: 'rework',
      label: t('semantics.trace_lock_pending_sync_count', { count: count }),
      reason: t('semantics.doc_code_trace_lock_expired_refresh_sync'),
      i18nKey: 'semantics.trace_lock_pending_sync_count',
      i18nParams: { count },
      reasonI18nKey: 'semantics.doc_code_trace_lock_expired_refresh_sync',
      reasonI18nParams: {},
      isFresh: false,
    };
  }
  if (normalizedStatus === 'fresh' || normalizedStatus === null) {
    return {
      status: 'completed',
      label: isPortfolio ? t('semantics.cross_repo_trace_lock_alignment') : t('semantics.trace_lock_alignment'),
      reason: null,
      i18nKey: isPortfolio ? 'semantics.cross_repo_trace_lock_alignment' : 'semantics.trace_lock_alignment',
      i18nParams: {},
      isFresh: true,
    };
  }
  return {
    status: 'rework',
    label: t('semantics.trace_lock_pending_verify'),
    reason: t('semantics.trace_lock_status_pending_verify_normalizedstatus', { normalized_status: normalizedStatus }),
    i18nKey: 'semantics.trace_lock_pending_verify',
    i18nParams: {},
    reasonI18nKey: 'semantics.trace_lock_status_pending_verify_normalizedstatus',
    reasonI18nParams: { normalized_status: normalizedStatus },
    isFresh: false,
  };
}
