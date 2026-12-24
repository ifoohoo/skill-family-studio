// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027
// 方案 D 统一门禁评估引擎（按归一化 check 分派，按 runtimeKind 逐类取且，阶段⑤上限 pending，零假绿）

import { STATE_SYMBOLS } from '../runtime-store/clarify-draft.mjs';
import { deriveVersionLockRailNodeState } from '../human-semantic-summary/version-lock-rail.mjs';
import { projectA2Value } from '../i18n/a2-projection.mjs';

function makeNode(id, label, status, reason = null, extra = {}) {
  const norm = (status === 'completed' || status === 'rework' || status === 'pending' || status === 'inactive')
    ? status
    : 'pending';
  return {
    id,
    label,
    status: norm,
    symbol: STATE_SYMBOLS[norm] || STATE_SYMBOLS.pending,
    ...(reason ? { reason } : {}),
    ...extra,
  };
}

function mapGateStatusToRailStatus(gateStatus) {
  if (gateStatus === 'completed' || gateStatus === 'verified_indirect') return 'completed';
  if (gateStatus === 'rework') return 'rework';
  return 'pending';
}

function classifyNormalizedCheck(rawCheck) {
  const c = String(rawCheck || '').trim().toLowerCase();
  if (!c) return 'external';
  if (c.startsWith('artifact-graph validate')) return 'validate';
  if (c.startsWith('artifact-graph version-lock audit')) return 'version_lock';
  if (c.startsWith('artifact-graph alignment-audit')) return 'alignment_audit';
  if (c.includes('e2e-test-execute') || c.includes('playwright')) return 'web_e2e';
  if (c.includes('unit-tests') || c.includes('integration-tests') || c.includes('complete-unit')) return 'unit_integration';
  return 'external';
}

const E2E_ARTIFACT_ID_RE = /^E2E-[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const E2E_DOC_ID_RE = /^E2E-[A-Za-z0-9][A-Za-z0-9._-]*$/;
const E2E_CASE_ID_RE = /^(E2E-[A-Za-z0-9][A-Za-z0-9._-]*):(TC-[A-Za-z0-9][A-Za-z0-9._-]*)$/;
const E2E_FILE_ID_RE = /^(E2E-[A-Za-z0-9][A-Za-z0-9._-]*):FILE$/;

function parseE2eNodeId(raw) {
  let id = String(raw ?? '').trim();
  if (!id) return null;
  if (id.startsWith('e2e_test:')) id = id.slice('e2e_test:'.length).trim();
  const caseMatch = E2E_CASE_ID_RE.exec(id);
  if (caseMatch) return { docId: caseMatch[1], caseId: `${caseMatch[1]}:${caseMatch[2]}` };
  const fileMatch = E2E_FILE_ID_RE.exec(id);
  if (fileMatch) return { docId: fileMatch[1], caseId: null };
  if (E2E_DOC_ID_RE.test(id)) return { docId: id, caseId: null };
  return null;
}

function extractE2eNodeId(node) {
  if (!node || typeof node !== 'object') return null;
  const type = String(node.type ?? node.artifactType ?? node.kind ?? '').trim();
  const uid = String(node.uid ?? '').trim();
  const candidates = [node.code, node.id, node.artifactId, uid]
    .filter(candidate => typeof candidate === 'string' && candidate.trim());
  const hasE2ePrefix = candidates.some(candidate => candidate.trim().startsWith('e2e_test:'));
  if (type !== 'e2e_test' && !uid.startsWith('e2e_test:') && !hasE2ePrefix) return null;
  const parsedCandidates = candidates
    .map(parseE2eNodeId)
    .filter(Boolean);
  return parsedCandidates.find(item => item.caseId) || parsedCandidates[0] || null;
}

/**
 * 从制品图谱 e2e_test 节点单源派生 E2E 声明列表：
 * - 某文档下存在显式 :TC-* 子节点时展开为用例级（E2E-xxx:TC-yyy），不再保留文档级；
 * - 某文档无 :TC-* 子节点时保守降级为文档级（E2E-xxx）。
 */
export function deriveDeclaredE2eArtifactsFromGraph(graph) {
  const nodes = Array.isArray(graph)
    ? graph
    : (Array.isArray(graph?.nodes) ? graph.nodes : []);
  const docLevel = new Set();
  const tcByDoc = new Map();
  for (const node of nodes) {
    const parsed = extractE2eNodeId(node);
    if (!parsed) continue;
    if (parsed.caseId) {
      if (!tcByDoc.has(parsed.docId)) tcByDoc.set(parsed.docId, new Set());
      tcByDoc.get(parsed.docId).add(parsed.caseId);
    } else {
      docLevel.add(parsed.docId);
    }
  }
  const declared = new Set();
  for (const docId of docLevel) {
    if (!tcByDoc.has(docId)) declared.add(docId);
  }
  for (const caseIds of tcByDoc.values()) {
    for (const id of caseIds) declared.add(id);
  }
  return [...declared].sort((a, b) => a.localeCompare(b));
}

function normalizeReceiptE2eId(raw) {
  const id = String(raw ?? '').trim();
  if (!E2E_ARTIFACT_ID_RE.test(id)) return null;
  const fileMatch = E2E_FILE_ID_RE.exec(id);
  return fileMatch ? fileMatch[1] : id;
}

function normalizeDeclaredE2eArtifacts(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[\s,]+/) : []);
  const set = new Set();
  for (const item of list) {
    const id = String(item || '').trim();
    if (E2E_ARTIFACT_ID_RE.test(id)) set.add(id);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

function evaluateRemoteE2eGate({ evidence }) {
  if (evidence?.declaredE2eArtifacts === undefined) {
    return {
      status: 'pending',
      evidenceKind: 'none',
      reason: '制品图谱加载中，E2E 声明待评估',
    };
  }
  const remoteReceipt = evidence?.remoteReceipt || null;
  const declared = normalizeDeclaredE2eArtifacts(evidence?.declaredE2eArtifacts);
  const coverage = remoteReceipt?.e2eArtifactCoverage && typeof remoteReceipt.e2eArtifactCoverage === 'object'
    ? remoteReceipt.e2eArtifactCoverage
    : {};
  const toSet = value => new Set((Array.isArray(value) ? value : [])
    .map(normalizeReceiptE2eId)
    .filter(Boolean));
  const failedSet = new Set([...toSet(coverage.failedArtifacts), ...toSet(coverage.skippedArtifacts)]);
  const passedSet = new Set([...toSet(coverage.passedArtifacts)].filter(id => !failedSet.has(id)));
  const failedArtifacts = [...failedSet].sort((a, b) => a.localeCompare(b));
  const receiptFailed = Boolean(remoteReceipt && (remoteReceipt.status === 'failed' || Number(remoteReceipt.failed || 0) > 0));
  if (failedArtifacts.length > 0 || receiptFailed) {
    const failParts = [];
    if (failedArtifacts.length > 0) failParts.push(`失败的 E2E 制品：${failedArtifacts.join(', ')}`);
    if (Number(remoteReceipt?.failed || 0) > 0) failParts.push(`远端收据失败 ${Number(remoteReceipt.failed)} 项`);
    return {
      status: 'rework',
      evidenceKind: 'none',
      reason: `端到端测试执行收据存在失败项（${failParts.join('；') || '存在失败用例'}）`,
    };
  }
  if (declared.length === 0) {
    return {
      status: 'pending',
      evidenceKind: 'none',
      reason: '仓库尚未声明任何 E2E-* 制品，禁止以空集合直接放行 web_e2e 门禁',
    };
  }
  const missing = declared.filter(id => !passedSet.has(id));
  if (remoteReceipt && remoteReceipt.verifiedIndirect === true) {
    if (missing.length === 0) {
      return {
        status: 'verified_indirect',
        evidenceKind: 'remote_indirect',
        reason: null,
      };
    }
    return {
      status: 'pending',
      evidenceKind: 'none',
      reason: `远端收据未覆盖全部已声明的 E2E 制品，待补齐：${missing.join(', ')}`,
    };
  }
  const pendingParts = [];
  pendingParts.push(remoteReceipt ? '远端收据尚未满足五重间接证据校验' : '尚未导入远端测试收据');
  if (missing.length > 0) pendingParts.push(`待补齐 E2E 制品覆盖：${missing.join(', ')}`);
  return {
    status: 'pending',
    evidenceKind: 'none',
    reason: pendingParts.join('；'),
  };
}

function evaluateUnitIntegrationGate({ gate, evidence }) {
  const kinds = Array.isArray(evidence?.discoveredRuntimeKinds) ? evidence.discoveredRuntimeKinds : [];
  const hasNode = kinds.includes('node');
  const hasPython = kinds.includes('python');
  const otherKinds = kinds.filter(k => k !== 'node' && k !== 'python');

  const parts = [];
  const failReasons = [];
  let hasRework = false;
  let hasPending = false;
  let usedRemoteIndirect = false;

  if (kinds.length === 0) {
    if (evidence?.truth2TestsOk) {
      return {
        status: 'completed',
        evidenceKind: 'local_signed',
        reason: null,
        detailLabel: '本机测试收据通过',
      };
    }
    return {
      status: evidence?.latestTestFailed ? 'rework' : 'pending',
      evidenceKind: 'none',
      reason: evidence?.latestTestFailed
        ? '最近一次实测存在失败项，请修复后复跑'
        : '尚未发现自动化测试脚本或有效测试收据',
      detailLabel: '待补齐测试收据',
    };
  }

  if (hasNode) {
    if (evidence?.truth2TestsOk) {
      parts.push('Node 本机签发通过');
    } else if (evidence?.latestTestFailed || evidence?.dirtySinceLastPassWithPriorPass) {
      hasRework = true;
      failReasons.push(evidence?.latestTestFailed ? '本机 Node 测试存在失败项' : '源码变动后本机 Node 测试收据已过期');
    } else {
      hasPending = true;
      failReasons.push('尚缺本机 Node 全量测试通过收据');
    }
  }

  if (hasPython) {
    const rr = evidence?.remoteReceipt || null;
    if (rr && rr.verifiedIndirect === true) {
      usedRemoteIndirect = true;
      parts.push('Python 远端实测通过（提交一致，间接证据）');
    } else if (rr && (rr.status === 'failed' || Number(rr.failed || 0) > 0)) {
      hasRework = true;
      failReasons.push(rr.staleReason || `已导入的 Python 远端收据存在 ${Number(rr.failed || 0)} 项失败用例`);
    } else if (rr && rr.status === 'passed') {
      if (rr.coverageScope === 'partial' && rr.commitMatchesHead) {
        // 与当前本机提交一致的局部 TDD 聚焦套件标为 pending（未达全覆盖，不误报返工）
        hasPending = true;
        failReasons.push(rr.staleReason || '已导入与当前提交一致的局部远端通过摘要，待补齐全量脚本覆盖与干净工作树后放行交付');
      } else {
        // 提交漂移、全量收据因后续改码变脏失效、或漏配 xunit1 导致零文件命中，一律点亮返工告警（与 Node 过期语义对称）
        hasRework = true;
        failReasons.push(rr.staleReason || '已导入的 Python 远端收据与当前代码状态不一致或缺少有效文件覆盖，请在远端重跑后重新导入');
      }
    } else {
      hasPending = true;
      failReasons.push('Python 测试待远端工作站执行并导入绑定当前提交的收据');
    }
  }

  if (otherKinds.length > 0) {
    hasPending = true;
    failReasons.push(`存在 Studio 暂不支持自动核验的技术栈测试 (${otherKinds.join(', ')})`);
  }

  if (hasRework) {
    return {
      status: 'rework',
      evidenceKind: usedRemoteIndirect ? 'remote_indirect' : 'none',
      reason: failReasons.join('；'),
      detailLabel: failReasons[0] || gate.title,
    };
  }
  if (hasPending) {
    return {
      status: 'pending',
      evidenceKind: usedRemoteIndirect ? 'remote_indirect' : 'none',
      reason: failReasons.join('；'),
      detailLabel: failReasons[0] || gate.title,
    };
  }
  if (usedRemoteIndirect) {
    return {
      status: 'verified_indirect',
      evidenceKind: 'remote_indirect',
      reason: null,
      detailLabel: parts.join(' + '),
    };
  }
  return {
    status: 'completed',
    evidenceKind: 'local_signed',
    reason: null,
    detailLabel: parts.join(' + ') || '测试通过',
  };
}

/**
 * 方案 D 非技能族门禁评估与生命周期覆盖计算。
 * 当 profileContext 缺失或策略为 skill-family-three-truth 时返回 null（完全保留原技能族三真值逻辑）。
 */
function evaluateProfileExitGatesCore({ profileContext = null, evidence = {}, locale = null } = {}) {
  const policy = profileContext?.exitGatePolicy || null;
  if (!policy || policy === 'skill-family-three-truth') {
    return null;
  }

  const stageLabels = {
    verify: profileContext?.stageLabels?.verify || '测试与验证',
    release: profileContext?.stageLabels?.release || '交付就绪',
  };

  if (policy === 'unconfigured') {
    const testsTree = {
      moduleId: 'tests',
      title: `本页核对：${stageLabels.verify}`,
      nodes: [
        makeNode('profile_unconfigured_tests', '待初始化项目配置与制品图谱', 'pending', '请先在 ① 构想与对话完成建链'),
      ],
    };
    const releaseTree = {
      moduleId: 'release',
      title: `本页核对：${stageLabels.release}`,
      nodes: [
        makeNode('profile_unconfigured_release', '待建链后激活交付检查单', 'pending', '请先在 ① 构想与对话完成建链'),
      ],
    };
    return {
      exitGatePolicy: 'unconfigured',
      stageLabels,
      profileExitGates: {
        policy: 'unconfigured',
        allBlockingPassed: false,
        hasIndirectEvidence: false,
        gates: [],
        blockingReasons: ['项目尚未初始化 artifact-graph.config.yaml'],
      },
      stage4Override: { status: 'pending', reason: '待建链' },
      stage5Override: { status: 'pending', reason: '待建链' },
      subtreesOverride: { tests: testsTree, release: releaseTree },
      reworkReasonsOverride: [],
    };
  }

  if (policy === 'profile-config-invalid') {
    const errMsg = profileContext?.configErrors?.[0]?.message || 'artifact-graph.config.yaml 画像配置存在校验错误';
    const testsTree = {
      moduleId: 'tests',
      title: `本页核对：${stageLabels.verify}`,
      nodes: [makeNode('profile_config_error', '项目画像配置校验失败', 'rework', errMsg)],
    };
    const releaseTree = {
      moduleId: 'release',
      title: `本页核对：${stageLabels.release}`,
      nodes: [makeNode('profile_config_error_release', '请先修复画像配置后再核收', 'pending', errMsg)],
    };
    return {
      exitGatePolicy: 'profile-config-invalid',
      stageLabels,
      profileExitGates: {
        policy: 'profile-config-invalid',
        allBlockingPassed: false,
        hasIndirectEvidence: false,
        gates: [],
        blockingReasons: [errMsg],
        configErrors: profileContext?.configErrors || [],
      },
      stage4Override: { status: 'pending', reason: errMsg },
      stage5Override: { status: 'pending', reason: errMsg },
      subtreesOverride: { tests: testsTree, release: releaseTree },
      reworkReasonsOverride: [errMsg],
    };
  }

  // 策略：profile-exit-gates
  const evaluatedGates = [];

  // 1. Studio 前三核固有核心审阅门禁（source: 'studio-core'，明确区别于 Pack 声明）
  const revOk = Boolean(evidence.truth1ReviewAndReturnsOk);
  const revHasRework = Boolean(
    Number(evidence.changesRequestedCount || 0) > 0
    || Number(evidence.unresolvedAnnotationsCount || 0) > 0
    || Number(evidence.openReturnedSampleCount || 0) > 0
    || Number(evidence.pendingConfirmCount || 0) > 0,
  );
  const revReason = revOk
    ? null
    : (Number(evidence.changesRequestedCount || 0) > 0
      ? `有 ${evidence.changesRequestedCount} 项审阅结论标记为「需修改」`
      : (Number(evidence.unresolvedAnnotationsCount || 0) > 0
        ? `有 ${evidence.unresolvedAnnotationsCount} 条审阅批注尚未解决`
        : (Number(evidence.pendingConfirmCount || 0) > 0
          ? `有 ${evidence.pendingConfirmCount} 项修订待人工确认`
          : (evidence.hasUnreviewedDocs ? `尚有 ${evidence.unreviewedDocsCount || 1} 篇受管文档待首次审阅` : '人工审阅尚未清零'))));
  evaluatedGates.push({
    id: 'studio-core-review',
    source: 'studio-core',
    title: '人工审阅与批注清零',
    check: 'studio-core:review-clean',
    blocking: true,
    stackApplicable: true,
    status: revOk ? 'completed' : (revHasRework ? 'rework' : 'pending'),
    evidenceKind: revOk ? 'studio_review' : 'none',
    reason: revReason,
    actionId: null,
  });

  // 2. 按归一化 check 分派 Profile Pack 声明的全部 exitGates
  for (const gate of (Array.isArray(profileContext?.exitGates) ? profileContext.exitGates : [])) {
    const kind = classifyNormalizedCheck(gate.check);
    let status = 'pending';
    let evidenceKind = 'none';
    let reason = null;
    let actionId = null;

    if (kind === 'validate') {
      const errCnt = Number(evidence.graphErrorCount || 0);
      actionId = 'artifact_validate';
      if (errCnt === 0) {
        status = 'completed';
        evidenceKind = 'deterministic_cli';
      } else {
        status = 'rework';
        reason = `图谱校验发现 ${errCnt} 项结构错误`;
      }
    } else if (kind === 'version_lock') {
      actionId = 'version_lock_refresh';
      const vl = deriveVersionLockRailNodeState({
        isConfigured: true,
        lockPresent: Boolean(evidence.hasVersionLock),
        lockStatus: evidence.versionLockStatus ?? null,
        lockDrifted: Boolean(evidence.hasLockDrift),
        issueCount: Number(evidence.lockIssuesCount || 0),
        locale,
      });
      status = vl.isFresh ? 'completed' : vl.status;
      evidenceKind = vl.isFresh ? 'deterministic_cli' : 'none';
      reason = vl.reason;
    } else if (kind === 'alignment_audit') {
      if (evidence.alignmentHealthy === true) {
        status = 'completed';
        evidenceKind = 'deterministic_cli';
      } else if (evidence.alignmentHealthy === false) {
        status = 'rework';
        reason = '跨仓双向对齐审计存在漂移或未对齐项';
      } else {
        status = 'pending';
        reason = '待执行跨仓双向对齐审计';
      }
    } else if (kind === 'unit_integration') {
      const res = evaluateUnitIntegrationGate({ gate, evidence });
      status = res.status;
      evidenceKind = res.evidenceKind;
      reason = res.reason;
    } else if (kind === 'web_e2e') {
      const e2e = evidence.e2eReceipt || null;
      if (e2e) {
        if (e2e.passed === true && e2e.commitMatchesHead === true) {
          status = e2e.provenance === 'remote' ? 'verified_indirect' : 'completed';
          evidenceKind = e2e.provenance === 'remote' ? 'remote_indirect' : 'local_signed';
        } else if (e2e.passed === false) {
          status = 'rework';
          reason = '端到端测试执行收据存在失败项';
        } else {
          status = 'pending';
          reason = '尚无绑定当前提交的端到端测试执行收据';
        }
      } else {
        const remoteE2e = evaluateRemoteE2eGate({ evidence });
        status = remoteE2e.status;
        evidenceKind = remoteE2e.evidenceKind;
        reason = remoteE2e.reason;
      }
    } else {
      status = 'declared_external';
      evidenceKind = 'external';
      reason = `外部核验门禁（${gate.check || gate.id}），待外部核验`;
    }

    evaluatedGates.push({
      id: gate.id,
      source: 'profile-pack',
      title: gate.title,
      check: gate.check,
      blocking: gate.blocking !== false,
      stackApplicable: gate.stackApplicable !== false,
      ...(gate.applicableNote ? { applicableNote: gate.applicableNote } : {}),
      status,
      evidenceKind,
      reason,
      actionId,
    });
  }

  const blockingGates = evaluatedGates.filter(g => g.blocking !== false);
  const blockingRework = blockingGates.filter(g => g.status === 'rework');
  const blockingPendingOrExternal = blockingGates.filter(g => g.status === 'pending' || g.status === 'declared_external');
  const hasIndirectEvidence = blockingGates.some(g => g.status === 'verified_indirect');
  const allBlockingPassed = blockingGates.length > 0 && blockingRework.length === 0 && blockingPendingOrExternal.length === 0;

  // 阶段 ④ (verify) 状态：仅在所有阻断门禁均为 completed 或 verified_indirect 时通过
  let stage4Status = 'pending';
  let stage4Reason = null;
  if (blockingRework.length > 0) {
    stage4Status = 'rework';
    stage4Reason = blockingRework[0].reason || `${blockingRework[0].title} 未通过`;
  } else if (allBlockingPassed) {
    stage4Status = 'completed';
    stage4Reason = hasIndirectEvidence ? '全部阻断门禁已达标（含远端间接证据）' : null;
  } else {
    stage4Status = 'pending';
    stage4Reason = blockingPendingOrExternal[0]?.reason || '尚有阻断门禁待完成';
  }

  // P0-A: 阶段 ⑤ (release / 交付就绪) 在 profile 模式下最高锁定为 pending，无外部交付证据严禁亮 completed
  let stage5Status = 'pending';
  let stage5Reason = null;
  if (blockingRework.length > 0) {
    stage5Status = 'rework';
    stage5Reason = blockingRework[0].reason || `${blockingRework[0].title} 未通过`;
  } else if (allBlockingPassed) {
    stage5Status = 'pending';
    stage5Reason = hasIndirectEvidence
      ? '全部阻断门禁已达标（含远端间接证据），可按领域流程执行交付'
      : '全部阻断门禁已达标，可按领域流程执行交付';
  } else {
    stage5Status = 'pending';
    stage5Reason = `尚有 ${blockingPendingOrExternal.length} 项阻断门禁待补齐`;
  }

  const testsNodes = evaluatedGates.map(g => {
    const railStatus = mapGateStatusToRailStatus(g.status);
    const prefix = g.blocking === false ? '[建议] ' : '';
    const suffix = g.status === 'verified_indirect' ? '（远端间接证据）' : '';
    return makeNode(`gate:${g.id}`, `${prefix}${g.title}${suffix}`, railStatus, g.reason, {
      gateId: g.id,
      gateStatus: g.status,
      actionId: g.actionId,
    });
  });

  const releaseNodes = [
    makeNode(
      'profile_deliver_gates',
      allBlockingPassed ? '全部阻断门禁已达标，可交付' : `待补齐阻断门禁 (${blockingRework.length + blockingPendingOrExternal.length} 项)`,
      blockingRework.length > 0 ? 'rework' : 'pending',
      stage5Reason,
    ),
  ];

  const reworkReasons = [];
  for (const g of blockingRework) {
    reworkReasons.push(g.reason || `${g.title} 未通过`);
  }

  return {
    exitGatePolicy: 'profile-exit-gates',
    stageLabels,
    profileExitGates: {
      policy: 'profile-exit-gates',
      allBlockingPassed,
      hasIndirectEvidence,
      gates: evaluatedGates,
      blockingReasons: [...blockingRework, ...blockingPendingOrExternal].map(g => g.reason || g.title),
    },
    stage4Override: { status: stage4Status, reason: stage4Reason },
    stage5Override: { status: stage5Status, reason: stage5Reason },
    subtreesOverride: {
      tests: { moduleId: 'tests', title: `本页核对：${stageLabels.verify}`, nodes: testsNodes },
      release: { moduleId: 'release', title: `本页核对：${stageLabels.release}`, nodes: releaseNodes },
    },
    reworkReasonsOverride: reworkReasons,
  };
}

export function evaluateProfileExitGates(options = {}) {
  const locale = options?.locale ?? null;
  return projectA2Value(evaluateProfileExitGatesCore(options), locale);
}

/**
 * 将方案 D 门禁评估结果安全叠加到基础生命周期推导结果上。
 * - 当未传 profileContext 或策略为 skill-family-three-truth 时，100% 保留原有三真值门禁语义，仅附加 exitGatePolicy 与 stageLabels。
 * - 当策略为 profile-exit-gates / unconfigured / profile-config-invalid 时，接管阶段 ④/⑤ 与 tests/release 子树，并将 threeTruthGate 标为不适用。
 */
export function applyProfileExitGatesToLifecycle({
  baseResult,
  profileContext = null,
  evidence = {},
  validActiveModule = 'dialogue',
  locale = null,
} = {}) {
  const ttg = baseResult?.threeTruthGate || {};
  const ttgD = ttg.details || {};
  const reviewGateBlocked = Boolean(baseResult?.reviewGate?.blocked);
  const reviewGateBlockingCount = Number(baseResult?.reviewGate?.blockingCount || 0);
  const mergedEvidence = {
    truth1ReviewAndReturnsOk: Boolean(ttg.truth1ReviewAndReturnsOk) && !reviewGateBlocked,
    changesRequestedCount: Number(ttgD.changesRequestedCount || 0),
    unresolvedAnnotationsCount: Number(ttgD.unresolvedAnnotationsCount || 0),
    openReturnedSampleCount: Number(ttgD.openReturnedSampleCount || 0),
    pendingConfirmCount: Number(ttgD.pendingConfirmCount ?? ttg.pendingConfirmCount ?? 0),
    hasUnreviewedDocs: Boolean(ttg.hasUnreviewedDocs || reviewGateBlocked),
    unreviewedDocsCount: Math.max(Number(ttg.unreviewedDocsCount || 0), reviewGateBlockingCount),
    truth2TestsOk: Boolean(ttg.truth2TestsOk),
    dirtySinceLastPassWithPriorPass: Boolean(ttgD.hasValidPassReceipt && ttgD.dirtySinceLastPass),
    ...evidence,
  };
  const isExemptLegacy = Boolean(
    ttg.isPureDocsExempt
    || ttg.isDeterministicScriptExempt,
  );
  const evalRes = evaluateProfileExitGates({ profileContext, evidence: mergedEvidence, locale });
  if (!evalRes) {
    const legacyResult = {
      ...baseResult,
      exitGatePolicy: 'skill-family-three-truth',
      stageLabels: {
        verify: isExemptLegacy ? '测试与验证' : '测试与盲测',
        release: '试用与发布',
      },
      profileExitGates: null,
    };
    const threeTrack = mergedEvidence.threeTrackSummary;
    if (!threeTrack?.uiBootstrapRequired) return projectA2Value(legacyResult, locale);
    const checks = [
      { id: 'e2e_visual', label: '真实交互、无障碍与实拍巡检', passed: threeTrack.track1?.passed === true && threeTrack.track1?.visualPassed === true, status: threeTrack.track1?.status, pendingReason: '待完成当前源码的全量测试、真实交互、无障碍与实拍巡检' },
      { id: 'blindwalk', label: '零先验多模态体验核收', passed: threeTrack.track2?.status === 'passed', status: threeTrack.track2?.status, pendingReason: '待独立多模态宿主完成零先验体验核收' },
      { id: 'visual_review', label: '视觉与无障碍多模态核收', passed: threeTrack.track3?.status === 'passed', status: threeTrack.track3?.status, pendingReason: '待独立多模态宿主完成视觉与无障碍核收' },
    ];
    const incomplete = checks.filter(check => !check.passed);
    const uiBootstrapGate = { required: true, passed: incomplete.length === 0, checks };
    if (incomplete.length === 0) return projectA2Value({ ...legacyResult, uiBootstrapGate }, locale);
    const hasRework = incomplete.some(check => ['failed', 'visual_stale', 'tests_dirty', 'stale', 'needs_fix'].includes(check.status));
    const reason = `${incomplete[0].label}未完成：${['stale', 'visual_stale', 'tests_dirty'].includes(incomplete[0].status) ? '源码或截图已变化，旧证据已过期' : incomplete[0].pendingReason}`;
    const gateStatus = hasRework ? 'rework' : 'pending';
    const macroStages = (Array.isArray(baseResult.macroStages) ? baseResult.macroStages : []).map(stage => {
      if (stage?.id === 'verify') return makeNode('verify', stage.label || '④ 测试与盲测', gateStatus, reason);
      if (stage?.id === 'release') return makeNode('release', stage.label || '⑤ 试用与发布', 'pending', `UI 自举三轨核收未完成，共 ${incomplete.length} 项待闭环`);
      return stage;
    });
    return projectA2Value({
      ...legacyResult,
      macroStages,
      uiBootstrapGate,
      reworkReasons: hasRework ? [reason, ...(baseResult.reworkReasons || [])] : (baseResult.reworkReasons || []),
      threeTruthGate: { ...ttg, passed: false, canRelease: false },
    }, locale);
  }

  const macroStages = (Array.isArray(baseResult.macroStages) ? baseResult.macroStages : []).map(stage => {
    if (stage?.id === 'verify' && evalRes.stage4Override) {
      return makeNode('verify', `④ ${evalRes.stageLabels.verify}`, evalRes.stage4Override.status, evalRes.stage4Override.reason || null);
    }
    if (stage?.id === 'release' && evalRes.stage5Override) {
      return makeNode('release', `⑤ ${evalRes.stageLabels.release}`, evalRes.stage5Override.status, evalRes.stage5Override.reason || null);
    }
    return stage;
  });

  const subpathTreesByModule = {
    ...(baseResult.subpathTreesByModule || {}),
    ...(evalRes.subtreesOverride || {}),
  };
  const nextActiveSubpathTree = subpathTreesByModule[validActiveModule] || baseResult.activeSubpathTree;

  return projectA2Value({
    ...baseResult,
    macroStages,
    subpathTreesByModule,
    activeSubpathTree: nextActiveSubpathTree,
    reworkReasons: evalRes.reworkReasonsOverride || [],
    exitGatePolicy: evalRes.exitGatePolicy,
    stageLabels: evalRes.stageLabels,
    profileExitGates: evalRes.profileExitGates,
    threeTruthGate: {
      ...(baseResult.threeTruthGate || {}),
      applicable: false,
      passed: false,
      canRelease: false,
      canRecoverFromRework: false,
    },
  }, locale);
}
