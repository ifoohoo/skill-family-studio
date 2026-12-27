// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU012
// @feature STU020
// @scenario S-017
// @scenario S-025

import { dirname } from 'node:path';
import { resolveRuntimeTargetPath } from '../runtime-bridge.mjs';
import {
  normalizeSliceId,
  readUiState,
  validatePipelineAssembly,
  writeUiState,
} from '../runtime-store.mjs';
import { inspectPublicChatSensitivity } from '../sheet-guard.mjs';
import { sanitizeBackfillModuleIds } from '../guided-workbench.mjs';
import { snapshotReviewTargetHashes } from '../review-state/review-archive.mjs';
import { inspectColdReviewRoundStates } from '../review-state/cold-review-rounds.mjs';
import {
  buildIsolatedDenyReadPaths,
  resolveAndValidateIsolatedTokenRequest,
} from '../stage-pipeline/session-registry-isolation.mjs';
import { computeTurnPayloadHash, dispatchWithTurnDedup } from '../stage-pipeline/turn-dedup-ledger.mjs';
import { maskDeepStringsWithSecrets, resolveEffectiveEndpointTier, sendJson } from './http-security.mjs';

export async function handlePostSessionsUiStateRoutes(ctx, mut, req, res, url, pathname, reqMethod) {
if (pathname === '/api/studio/ui-state') {
  await (async () => {
          if (ctx.readonlyLocked || !ctx.activeWritable) {
            sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', i18nKey: 'server.error.routes_post_sessions_ui_state_1', i18nParams: {  }, error: '当前控制台处于只读状态，禁止修改界面持久化状态。' });
            return;
          }
          if (!mut.requireV1Csrf()) return;
          const extraSecrets = await ctx.getExtraSecrets();
          const result = await ctx.enqueueWrite(async () => {
            const current = await readUiState({
              workspaceRoot: ctx.activeRootReal,
              homeDir: ctx.effectiveHomeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
            });
            const curState = current.state;
            const nestedUiState = mut.body.uiState && typeof mut.body.uiState === 'object' && !Array.isArray(mut.body.uiState)
              ? mut.body.uiState
              : null;
            const basePayload = nestedUiState || mut.body;
            const candidateConsumerLockMode = basePayload.consumerLockMode !== undefined
              ? basePayload.consumerLockMode
              : mut.body.consumerLockMode;
            const candidateSecurityTier = basePayload.securityTier !== undefined
              ? basePayload.securityTier
              : mut.body.securityTier;
            const onboardingCandidates = [
              ...(basePayload.onboarding !== undefined ? [basePayload.onboarding] : []),
              ...(nestedUiState && mut.body.onboarding !== undefined ? [mut.body.onboarding] : []),
            ];
            const togglesCandidates = [
              ...(basePayload.pipelineNodeToggles !== undefined ? [basePayload.pipelineNodeToggles] : []),
              ...(nestedUiState && mut.body.pipelineNodeToggles !== undefined ? [mut.body.pipelineNodeToggles] : []),
            ];
            const wizardPatches = [
              ...(basePayload.wizardBySlice && typeof basePayload.wizardBySlice === 'object' ? [basePayload.wizardBySlice] : []),
              ...(nestedUiState && mut.body.wizardBySlice && typeof mut.body.wizardBySlice === 'object' ? [mut.body.wizardBySlice] : []),
            ];

            if (curState.consumerLockMode === 'locked_consumer') {
              if (candidateConsumerLockMode === 'editable' || mut.body.consumerLockMode === 'editable') {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_2', i18nParams: {  }, error: '只读锁定消费态禁止解锁编辑模式。' },
                };
              }
              if (basePayload.entryRole === 'author' || mut.body.entryRole === 'author') {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_3', i18nParams: {  }, error: '只读锁定消费态禁止切换为制作者编辑视角。' },
                };
              }
              if (candidateSecurityTier !== undefined && candidateSecurityTier !== curState.securityTier) {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_4', i18nParams: {  }, error: '只读锁定消费态禁止篡改安全档位 securityTier。' },
                };
              }
              const prevOnb = curState.onboarding || { completed: false, dismissed: false, currentStepId: null };
              for (const candOnb of onboardingCandidates) {
                if (!candOnb || typeof candOnb !== 'object' || Array.isArray(candOnb)) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_5', i18nParams: {  }, error: '只读锁定消费态禁止修改新手引导状态。' },
                  };
                }
                const normCand = {
                  completed: Boolean(candOnb.completed),
                  dismissed: Boolean(candOnb.dismissed),
                  currentStepId: typeof candOnb.currentStepId === 'string' && candOnb.currentStepId.trim()
                    ? candOnb.currentStepId.trim()
                    : null,
                };
                if (
                  normCand.completed !== Boolean(prevOnb.completed)
                  || normCand.dismissed !== Boolean(prevOnb.dismissed)
                  || normCand.currentStepId !== (prevOnb.currentStepId || null)
                ) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_5', i18nParams: {  }, error: '只读锁定消费态禁止修改新手引导状态。' },
                  };
                }
              }
              for (const togglesCandidate of togglesCandidates) {
                if (JSON.stringify(togglesCandidate) !== JSON.stringify(curState.pipelineNodeToggles || {})) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_6', i18nParams: {  }, error: '只读锁定消费态禁止变更环节组装配置。' },
                  };
                }
              }
              for (const slicePatch of wizardPatches) {
                for (const [sid, inc] of Object.entries(slicePatch)) {
                  const prev = curState.wizardBySlice?.[normalizeSliceId(sid)] || {};
                  if (!inc || typeof inc !== 'object') continue;
                  const changedProtected = (inc.artifactKind !== undefined && inc.artifactKind !== prev.artifactKind)
                    || (inc.lockedUserEdits !== undefined && JSON.stringify(inc.lockedUserEdits) !== JSON.stringify(prev.lockedUserEdits || {}))
                    || (inc.userDecision !== undefined && JSON.stringify(inc.userDecision) !== JSON.stringify(prev.userDecision || null))
                    || (inc.verifiedReleaseId !== undefined && inc.verifiedReleaseId !== prev.verifiedReleaseId);
                  if (changedProtected) {
                    return {
                      status: 403,
                      payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', i18nKey: 'server.error.routes_post_sessions_ui_state_7', i18nParams: {  }, error: '只读锁定消费态禁止篡改已锁定模块规则。' },
                    };
                  }
                }
              }
            }

            for (const togglesCandidate of togglesCandidates) {
              const check = validatePipelineAssembly(togglesCandidate);
              if (!check.valid) {
                return {
                  status: 400,
                  payload: {
                    ok: false,
                    code: check.errorCode || 'PIPELINE_ASSEMBLY_INVALID',
                    missingDimensions: check.missingDimensions,
                    missingDimensionLabels: check.missingDimensionLabels,
                    disabledRequiredNodes: check.disabledRequiredNodes,
                    error: check.message,
                  },
                };
              }
            }

            const effectiveToggles = basePayload.pipelineNodeToggles !== undefined
              ? basePayload.pipelineNodeToggles
              : mut.body.pipelineNodeToggles;
            const effectiveWizardBySlice = basePayload.wizardBySlice && typeof basePayload.wizardBySlice === 'object'
              ? basePayload.wizardBySlice
              : (mut.body.wizardBySlice && typeof mut.body.wizardBySlice === 'object' ? mut.body.wizardBySlice : undefined);
            // dailyRunCursor 仅允许更新非受控 UI 浏览游标，签字台账/批号与版本锁由专有路由维护
            const nextDailyCursorPatch = basePayload.dailyRunCursor && typeof basePayload.dailyRunCursor === 'object'
              ? (() => {
                  const safeDaily = { ...basePayload.dailyRunCursor };
                  delete safeDaily.signoffStatus;
                  delete safeDaily.signoffNote;
                  delete safeDaily.signoffLedger;
                  delete safeDaily.activeBatchJobId;
                  delete safeDaily.pinnedBatchReleaseId;
                  delete safeDaily.batchProgress;
                  delete safeDaily.costModelerConfirmed;
                  return safeDaily;
                })()
              : null;

            const merged = {
              ...curState,
              ...(basePayload.triView !== undefined ? { triView: basePayload.triView } : {}),
              ...(basePayload.developerDetailsExpanded !== undefined ? { developerDetailsExpanded: Boolean(basePayload.developerDetailsExpanded) } : {}),
              ...(basePayload.activeWizardSliceId !== undefined ? { activeWizardSliceId: basePayload.activeWizardSliceId } : {}),
              ...(basePayload.activeScreen !== undefined ? { activeScreen: basePayload.activeScreen } : {}),
              ...(basePayload.activeScenario !== undefined ? { activeScenario: basePayload.activeScenario } : {}),
              ...(basePayload.sidebarCollapsed !== undefined ? { sidebarCollapsed: Boolean(basePayload.sidebarCollapsed) } : {}),
              ...(basePayload.rightCanvasOpen !== undefined ? { rightCanvasOpen: Boolean(basePayload.rightCanvasOpen) } : {}),
              ...(basePayload.rightTab !== undefined ? { rightTab: basePayload.rightTab } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && basePayload.entryRole !== undefined ? { entryRole: basePayload.entryRole } : {}),
              ...(basePayload.densityMode !== undefined ? { densityMode: basePayload.densityMode } : {}),
              ...(basePayload.densityLockedByUser !== undefined ? { densityLockedByUser: Boolean(basePayload.densityLockedByUser) } : {}),
              ...(basePayload.densityLockedAt !== undefined ? { densityLockedAt: basePayload.densityLockedAt } : {}),
              ...(basePayload.densityAutoReason !== undefined ? { densityAutoReason: basePayload.densityAutoReason } : {}),
              ...(basePayload.previewRole !== undefined ? { previewRole: basePayload.previewRole } : {}),
              // returnedSampleTodo 与 returnSamples 仅允许由专有退回路由维护，ui-state 静默忽略客户端篡改
              ...(curState.returnSamples !== undefined ? { returnSamples: curState.returnSamples } : {}),
              ...(curState.returnedSampleTodo !== undefined ? { returnedSampleTodo: curState.returnedSampleTodo } : {}),
              ...(basePayload.dailyBatchDisposition !== undefined ? { dailyBatchDisposition: basePayload.dailyBatchDisposition } : {}),
              ...(basePayload.handoffReceipt !== undefined ? { handoffReceipt: basePayload.handoffReceipt } : {}),
              ...(basePayload.workbenchCursor && typeof basePayload.workbenchCursor === 'object'
                ? { workbenchCursor: { ...(curState.workbenchCursor || {}), ...basePayload.workbenchCursor } }
                : {}),
              ...(basePayload.taskBoardCursor && typeof basePayload.taskBoardCursor === 'object'
                ? { taskBoardCursor: { ...(curState.taskBoardCursor || {}), ...basePayload.taskBoardCursor } }
                : {}),
              ...(basePayload.overviewCursor !== undefined ? { overviewCursor: { ...(curState.overviewCursor || {}), ...(basePayload.overviewCursor || {}) } } : {}),
              ...(nextDailyCursorPatch ? { dailyRunCursor: { ...(curState.dailyRunCursor || {}), ...nextDailyCursorPatch } } : {}),
              ...(effectiveToggles !== undefined ? { pipelineNodeToggles: effectiveToggles } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && (basePayload.onboarding !== undefined || mut.body.onboarding !== undefined)
                ? {
                    onboarding: basePayload.onboarding !== undefined ? basePayload.onboarding : mut.body.onboarding,
                  }
                : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && (basePayload.modelBindings !== undefined || mut.body.modelBindings !== undefined)
                ? {
                    modelBindings: basePayload.modelBindings !== undefined ? basePayload.modelBindings : mut.body.modelBindings,
                  }
                : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && basePayload.securityTier !== undefined ? { securityTier: basePayload.securityTier } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && candidateConsumerLockMode !== undefined
                ? { consumerLockMode: candidateConsumerLockMode }
                : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && effectiveWizardBySlice
                ? {
                    wizardBySlice: (() => {
                      const protectedSliceFields = (sid, inc) => {
                        const normSid = normalizeSliceId(sid);
                        const prevSlice = curState.wizardBySlice?.[normSid] || null;
                        if (!inc || typeof inc !== 'object' || Array.isArray(inc)) return inc;
                        const nextSlice = {
                          ...inc,
                          evalPassed: Boolean(prevSlice?.evalPassed),
                          blindTested: Boolean(prevSlice?.blindTested),
                          ...(Array.isArray(prevSlice?.blindEvalItems) ? { blindEvalItems: prevSlice.blindEvalItems } : {}),
                          ...(prevSlice?.latestScore !== undefined ? { latestScore: prevSlice.latestScore } : {}),
                          ...(prevSlice?.baselineScore !== undefined ? { baselineScore: prevSlice.baselineScore } : {}),
                          ...(prevSlice?.humanOracleDigest ? { humanOracleDigest: prevSlice.humanOracleDigest } : {}),
                          ...(prevSlice?.evaluatedAt ? { evaluatedAt: prevSlice.evaluatedAt } : {}),
                          ...(Number.isInteger(prevSlice?.evaluatedCaseCount) ? { evaluatedCaseCount: prevSlice.evaluatedCaseCount } : {}),
                          ...(prevSlice?.evalReceiptDigest ? { evalReceiptDigest: prevSlice.evalReceiptDigest } : {}),
                        };
                        if (!Array.isArray(prevSlice?.blindEvalItems)) delete nextSlice.blindEvalItems;
                        if (prevSlice?.latestScore === undefined) delete nextSlice.latestScore;
                        if (prevSlice?.baselineScore === undefined) delete nextSlice.baselineScore;
                        if (!prevSlice?.humanOracleDigest) delete nextSlice.humanOracleDigest;
                        if (!prevSlice?.evaluatedAt) delete nextSlice.evaluatedAt;
                        if (!Number.isInteger(prevSlice?.evaluatedCaseCount)) delete nextSlice.evaluatedCaseCount;
                        if (!prevSlice?.evalReceiptDigest) delete nextSlice.evalReceiptDigest;
                        if (nextSlice.iterationDraft && typeof nextSlice.iterationDraft === 'object') {
                          nextSlice.iterationDraft = {
                            ...nextSlice.iterationDraft,
                            evalPassed: Boolean(prevSlice?.iterationDraft?.evalPassed),
                            blindTested: Boolean(prevSlice?.iterationDraft?.blindTested),
                            evaluatedAt: prevSlice?.iterationDraft?.evaluatedAt ?? null,
                            ...(Number.isInteger(prevSlice?.iterationDraft?.evaluatedCaseCount)
                              ? { evaluatedCaseCount: prevSlice.iterationDraft.evaluatedCaseCount }
                              : {}),
                            ...(prevSlice?.iterationDraft?.evalReceiptDigest
                              ? { evalReceiptDigest: prevSlice.iterationDraft.evalReceiptDigest }
                              : {}),
                            ...(prevSlice?.iterationDraft?.latestScore !== undefined
                              ? { latestScore: prevSlice.iterationDraft.latestScore }
                              : {}),
                          };
                          if (!Number.isInteger(prevSlice?.iterationDraft?.evaluatedCaseCount)) delete nextSlice.iterationDraft.evaluatedCaseCount;
                          if (!prevSlice?.iterationDraft?.evalReceiptDigest) delete nextSlice.iterationDraft.evalReceiptDigest;
                          if (prevSlice?.iterationDraft?.latestScore === undefined) delete nextSlice.iterationDraft.latestScore;
                        }
                        return nextSlice;
                      };
                      const sanitizedPatch = Object.fromEntries(
                        Object.entries(effectiveWizardBySlice).map(([sid, val]) => [sid, protectedSliceFields(sid, val)]),
                      );
                      return basePayload.replaceWizardBySlice === true
                        ? sanitizedPatch
                        : { ...(curState.wizardBySlice || {}), ...sanitizedPatch };
                    })(),
                  }
                : {}),
            };
            const saved = await writeUiState(
              { workspaceRoot: ctx.activeRootReal, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir },
              merged,
              { extraSecrets },
            );
            return { status: 200, payload: { ok: true, uiState: saved, ...saved } };
          });
          sendJson(res, result.status, { ...result.payload, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/explore/send' || pathname === '/api/studio/sessions/send') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('发送流式协作会话指令')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: mut.body.endpointTier,
          });
          const msgText = String(mut.body.message || mut.body.prompt || '');
          const smpText = String(mut.body.sampleText || '');
          const combined = [msgText, smpText].filter(Boolean).join('\n');
          if (combined.trim()) {
            const sens = inspectPublicChatSensitivity(combined, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                hits: Array.isArray(sens.hits) ? sens.hits : [],
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_explore_send', i18nParams: {} })),
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截探索发送。',
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          const reqIsolatedToken = typeof mut.body.isolatedToken === 'string' ? mut.body.isolatedToken.trim() : '';
          const hasClientIsolatedPathOverride = Boolean(
            (typeof mut.body.isolatedWorkDir === 'string' && mut.body.isolatedWorkDir.trim())
            || (typeof mut.body.isolatedWorkspaceRoot === 'string' && mut.body.isolatedWorkspaceRoot.trim())
            || (reqIsolatedToken && Array.isArray(mut.body.addDirs) && mut.body.addDirs.length > 0),
          );
          let isolatedEntry = null;
          let isolatedDenyReadPaths = [];
          if (reqIsolatedToken || hasClientIsolatedPathOverride) {
            let clientSessionHasTurns = false;
            if (reqIsolatedToken && typeof mut.body.sessionId === 'string' && mut.body.sessionId.trim()) {
              const existingIsoSess = await ctx.sessionRegistry.getSession({
                workspaceRoot: target.storageRoot,
                homeDir: ctx.effectiveHomeDir,
                runtimeBaseDir: ctx.runtimeBaseDir,
                sessionId: mut.body.sessionId.trim(),
              }).catch(() => null);
              clientSessionHasTurns = Boolean(existingIsoSess && Array.isArray(existingIsoSess.turns) && existingIsoSess.turns.length > 0);
            }
            isolatedEntry = resolveAndValidateIsolatedTokenRequest({
              isolatedToken: reqIsolatedToken,
              repoRootReal: target.targetRepoReal || ctx.activeRootReal,
              clientSessionId: typeof mut.body.sessionId === 'string' ? mut.body.sessionId.trim() : null,
              hasClientPathOverride: hasClientIsolatedPathOverride,
              existingSessionHasTurns: clientSessionHasTurns,
            });
            if (isolatedEntry) {
              const registeredRepoRoots = [
                ctx.activeRootReal,
                target.targetRepoReal,
                target.storageRoot,
                ...(Array.isArray(ctx.allowedRoots) ? ctx.allowedRoots : []),
                ...(target.catalog?.byId ? [...target.catalog.byId.values()].map(r => r?.realPath || r?.rootReal || r?.path).filter(Boolean) : []),
              ].filter(Boolean);
              isolatedDenyReadPaths = buildIsolatedDenyReadPaths({
                repoRootReal: isolatedEntry.repoRootReal,
                runtimeBase: ctx.activeLayout?.runtimeBase || ctx.runtimeBaseDir || null,
                registeredRepoRoots,
                homeDir: ctx.effectiveHomeDir || ctx.homeDir,
                isolatedDirReal: isolatedEntry.isolatedDirReal,
              });
            }
          }
          const isIsolatedTurn = Boolean(isolatedEntry);

          const draftCtx = isIsolatedTurn
            ? null
            : await ctx.resolveActiveDraftContext({
                storageRoot: target.storageRoot,
                requestedTrack: mut.body.track || null,
                requestedSliceId: mut.body.sliceId || mut.body.draftSliceId || null,
                allowAmbiguous: true,
              }).catch(() => null);
          const activeDraftOverlayDir = !isIsolatedTurn && draftCtx?.track === 'draft'
            ? (draftCtx.rawFilesDir || draftCtx.filesDir || null)
            : null;
          const draftSliceId = !isIsolatedTurn && draftCtx?.track === 'draft' ? (draftCtx.sliceId || null) : null;
          const validatedReadOnlySources = !isIsolatedTurn && Array.isArray(mut.body.readOnlySourceFiles)
            ? mut.body.readOnlySourceFiles
                .filter(p => typeof p === 'string' && p.trim())
                .map(p => resolveRuntimeTargetPath(target.storageRoot, p, {
                  allowedRoots: [target.storageRoot, ctx.activeRootReal, ...ctx.allowedRoots],
                  strict: true,
                }))
            : [];
          const backfillModuleIds = isIsolatedTurn ? [] : sanitizeBackfillModuleIds(mut.body.backfillModuleIds);
          const isBackfillReadonlyTurn = backfillModuleIds.length > 0;
          const isReviewReadonlyRole = isIsolatedTurn || (typeof mut.body.role === 'string' && mut.body.role.trim().toLowerCase() === 'review');
          const enforcedDispatchTier = (isIsolatedTurn || isBackfillReadonlyTurn || isReviewReadonlyRole) ? 'think' : (mut.body.dispatchTier || null);
          const enforcedToolProfile = (isIsolatedTurn || isBackfillReadonlyTurn || isReviewReadonlyRole) ? 'readonly' : (mut.body.toolProfile || null);
          const normDispatchTierCheck = typeof enforcedDispatchTier === 'string' ? enforcedDispatchTier.trim().toLowerCase() : '';
          const normToolProfileCheck = typeof enforcedToolProfile === 'string' ? enforcedToolProfile.trim().toLowerCase() : '';
          const normRoleCheck = typeof mut.body.role === 'string' ? mut.body.role.trim().toLowerCase() : '';
          const normPermCheck = typeof mut.body.permissionMode === 'string' ? mut.body.permissionMode.trim().toLowerCase() : '';
          const resolvedTierCheck = normDispatchTierCheck === 'think'
            ? 'think'
            : normDispatchTierCheck === 'exec'
              ? 'exec'
              : (normToolProfileCheck === 'readonly' || normPermCheck === 'readonly' ? 'think' : 'exec');
          const resolvedProfileCheck = resolvedTierCheck === 'think'
            ? 'readonly'
            : (normToolProfileCheck === 'doc_edit' || normToolProfileCheck === 'code_and_test'
                ? normToolProfileCheck
                : 'code_and_test');
          if (
            (resolvedTierCheck === 'exec' && resolvedProfileCheck !== 'doc_edit')
            || (normRoleCheck === 'build' && resolvedProfileCheck !== 'doc_edit')
          ) {
            await ctx.assertReviewGateClear({
              record: target.targetRecord,
              repoReal: target.targetRepoReal,
              storageRoot: target.storageRoot,
              toolProfile: resolvedProfileCheck,
              anchor: mut.body.anchor || null,
              mentions: Array.isArray(mut.body.mentions) ? mut.body.mentions : [],
              actionLabel: '以代码与测试（code_and_test）权限启动受控执行',
            });
          }
          const addDirsFromReadOnly = [...new Set(
            validatedReadOnlySources.map(p => dirname(p)).filter(Boolean),
          )].slice(0, 6);
          // 冷读只读 review 首轮：仅采信受审目标路径，服务端独立从磁盘计算 SHA-256 并一次性冻结；忽略客户端提交的任何哈希。
          const coldRoleCheck = typeof mut.body.role === 'string' ? mut.body.role.trim().toLowerCase() : '';
          const coldTargetPathsRaw = Array.isArray(mut.body.coldReviewTargetPaths)
            ? mut.body.coldReviewTargetPaths
            : (Array.isArray(mut.body.targetPaths) ? mut.body.targetPaths : []);
          let serverColdReviewMeta = null;
          if (coldRoleCheck === 'review' && coldTargetPathsRaw.length > 0) {
            let existingColdSession = null;
            if (mut.body.sessionId) {
              existingColdSession = await ctx.sessionRegistry.getSession({
                workspaceRoot: target.storageRoot,
                homeDir: ctx.effectiveHomeDir,
                runtimeBaseDir: ctx.runtimeBaseDir,
                sessionId: mut.body.sessionId,
              }).catch(() => null);
            }
            const alreadyFrozen = Boolean(existingColdSession?.coldReviewMeta?.targetSnapshots?.length > 0);
            const isLaterTurn = Boolean(existingColdSession && Array.isArray(existingColdSession.turns) && existingColdSession.turns.length > 0);
            if (!alreadyFrozen && !isLaterTurn) {
              const coldRepoReal = target.targetRepoReal || ctx.activeRootReal;
              const frozenTargetSnapshots = await snapshotReviewTargetHashes(coldRepoReal, coldTargetPathsRaw);
              const coldRoundStates = await inspectColdReviewRoundStates({
                repoReal: coldRepoReal,
                targetSnapshots: frozenTargetSnapshots,
                runtimeBaseDir: ctx.runtimeBaseDir,
                homeDir: ctx.effectiveHomeDir,
              }).catch(() => null);
              serverColdReviewMeta = {
                targetSnapshots: frozenTargetSnapshots,
                reviewMode: coldRoundStates?.batchReviewMode === 'verify_only' ? 'verify_only' : 'full_cold_read',
                frozenAt: new Date().toISOString(),
              };
            }
          }
          const reqTurnId = typeof mut.body.turnId === 'string' ? mut.body.turnId.trim() : '';
          const reqRetryOf = typeof mut.body.retryOf === 'string' ? mut.body.retryOf.trim() : '';
          const resolvedModelIdArg = typeof mut.body.modelId === 'string' && mut.body.modelId.trim()
            ? mut.body.modelId.trim().slice(0, 120)
            : null;
          const rawBodyHostId = typeof mut.body.hostId === 'string' && mut.body.hostId.trim() ? mut.body.hostId.trim() : '';
          const resolvedHostIdArg = rawBodyHostId || 'auto';
          const payloadHash = computeTurnPayloadHash({
            sessionId: mut.body.sessionId || null,
            repoId: target.targetRecord?.id || null,
            hostId: resolvedHostIdArg,
            modelId: resolvedModelIdArg,
            role: mut.body.role || null,
            dispatchTier: enforcedDispatchTier,
            toolProfile: enforcedToolProfile,
            message: msgText,
            sampleText: smpText,
            mentions: Array.isArray(mut.body.mentions) ? mut.body.mentions : [],
            attachmentRefs: Array.isArray(mut.body.attachmentRefs) ? mut.body.attachmentRefs : [],
          });
          const dedupOut = await dispatchWithTurnDedup({
            workspaceRoot: target.storageRoot,
            homeDir: ctx.effectiveHomeDir || ctx.homeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            turnId: reqTurnId || null,
            retryOf: reqRetryOf || null,
            payloadHash,
            bootId: ctx.bootId || null,
            dispatchFn: () => ctx.sessionRegistry.sendTurn({
              workspaceRoot: target.storageRoot,
              homeDir: ctx.effectiveHomeDir || ctx.homeDir,
              runtimeBaseDir: ctx.runtimeBaseDir,
              sessionId: isIsolatedTurn ? null : (mut.body.sessionId || null),
              turnId: reqTurnId || null,
              repoId: target.targetRecord?.id || null,
              hostId: resolvedHostIdArg,
              preferredHostIdOverride: ctx.activePreferredHostId || undefined,
              fallbackPreferences: typeof ctx.lastValidPreferences === 'object' ? ctx.lastValidPreferences : null,
              effectiveHomeDir: ctx.effectiveHomeDir ?? null,
              env: ctx.env,
              modelId: resolvedModelIdArg,
              addDirs: isIsolatedTurn ? [] : addDirsFromReadOnly,
              role: isIsolatedTurn ? 'review' : (mut.body.role || null),
              sliceTrack: isIsolatedTurn ? null : (mut.body.sliceTrack || draftCtx?.track || null),
              anchor: isIsolatedTurn ? null : (mut.body.anchor || null),
              title: mut.body.title || null,
              message: msgText,
              sampleText: isIsolatedTurn ? '' : smpText,
              mentions: isIsolatedTurn ? [] : (Array.isArray(mut.body.mentions) ? mut.body.mentions : []),
              attachmentRefs: isIsolatedTurn ? [] : (Array.isArray(mut.body.attachmentRefs) ? mut.body.attachmentRefs : []),
              permissionMode: isIsolatedTurn ? 'readonly' : (mut.body.permissionMode || 'sandbox_auto'),
              dispatchTier: enforcedDispatchTier,
              toolProfile: enforcedToolProfile,
              parentTxnId: isIsolatedTurn ? null : (mut.body.parentTxnId || null),
              reviewTargets: isIsolatedTurn ? [] : (Array.isArray(mut.body.reviewTargets) ? mut.body.reviewTargets : []),
              sliceId: mut.body.clarifySliceId || 'default',
              injectGraphSummary: isIsolatedTurn ? false : undefined,
              activeDraftOverlayDir: isIsolatedTurn ? null : activeDraftOverlayDir,
              draftSliceId: isIsolatedTurn ? null : draftSliceId,
              readOnlySourceFiles: isIsolatedTurn ? [] : validatedReadOnlySources,
              ...(isIsolatedTurn
                ? {
                    isolatedToken: reqIsolatedToken,
                    isolatedWorkspaceRoot: isolatedEntry.isolatedDirReal,
                    isolatedMode: isolatedEntry.mode,
                    isolationDenyReadPaths: isolatedDenyReadPaths,
                    skipStage1PromptEnvelope: true,
                  }
                : {}),
              contextWindowTokens: mut.body.contextWindowTokens || null,
              extraSecrets,
              securityTier,
              endpointTier: effectiveTier,
              onTransactionCommitted: ctx.handleL2TransactionCommitted,
              onTurnFinalized: ctx.handleL3TurnFinalized,
              mockRunner: ctx.mockRunner,
              coldReviewMeta: isIsolatedTurn ? null : serverColdReviewMeta,
              clientStreamSeq: Number.isInteger(Number(mut.body.streamSeq)) ? Number(mut.body.streamSeq) : (Number.isInteger(Number(mut.body.clientStreamSeq)) ? Number(mut.body.clientStreamSeq) : null),
              clientDialogueEpoch: Number.isInteger(Number(mut.body.dialogueEpoch)) ? Number(mut.body.dialogueEpoch) : (Number.isInteger(Number(mut.body.clientDialogueEpoch)) ? Number(mut.body.clientDialogueEpoch) : null),
            }),
          });
          const sent = dedupOut.result;
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(sent, extraSecrets, effectiveTier), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/explore/steer' || pathname === '/api/studio/sessions/steer') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('向运行中的协作会话发送纠偏指令')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: ctx.effectiveHomeDir, runtimeBaseDir: ctx.runtimeBaseDir }).catch(() => null),
            ctx.getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: mut.body.endpointTier,
          });
          const steerMsg = String(mut.body.message || mut.body.prompt || '');
          if (steerMsg.trim()) {
            const sens = inspectPublicChatSensitivity(steerMsg, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                hits: Array.isArray(sens.hits) ? sens.hits : [],
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                ...(sens.i18nKey ? { i18nKey: sens.i18nKey, i18nParams: sens.i18nParams || {} } : (sens.message ? { i18nKey: 'server.error.dynamic_detail', i18nParams: { detail: sens.message } } : { i18nKey: 'server.error.public_sensitive_input_steer', i18nParams: {} })),
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截纠偏发送。',
                ...mut.issueNextCsrfFields(),
              });
              return;
            }
          }
          const steered = await ctx.sessionRegistry.steerRun({
            sessionId: mut.body.sessionId || '',
            runId: mut.body.runId || null,
            message: steerMsg,
          });
          const statusCode = steered.statusCode || (steered.ok ? 200 : 409);
          sendJson(res, statusCode, { ...maskDeepStringsWithSecrets(steered, extraSecrets, effectiveTier), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/explore/abort' || pathname === '/api/studio/sessions/abort') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (pathname === '/api/studio/sessions/abort' && await mut.rejectIfConsumerLocked('中止协作会话执行')) return;
          const aborted = await ctx.sessionRegistry.abortRun({
            sessionId: mut.body.sessionId || '',
            runId: mut.body.runId || null,
            streamSeq: Number.isInteger(Number(mut.body.streamSeq)) ? Number(mut.body.streamSeq) : null,
            dialogueEpoch: Number.isInteger(Number(mut.body.dialogueEpoch)) ? Number(mut.body.dialogueEpoch) : null,
            clientStreamSeq: Number.isInteger(Number(mut.body.clientStreamSeq)) ? Number(mut.body.clientStreamSeq) : null,
            clientDialogueEpoch: Number.isInteger(Number(mut.body.clientDialogueEpoch)) ? Number(mut.body.clientDialogueEpoch) : null,
          });
          sendJson(res, 200, { ...aborted, ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/explore/fork' || pathname === '/api/studio/sessions/fork') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('分叉探索会话')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const extraSecrets = await ctx.getExtraSecrets();
          const forked = await ctx.enqueueWrite(() => ctx.sessionRegistry.forkSession({
            workspaceRoot: target.storageRoot,
            homeDir: ctx.effectiveHomeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sessionId: mut.body.sessionId,
            fromTurnIndex: mut.body.fromTurnIndex,
            newTitle: mut.body.newTitle || null,
            hostId: mut.body.hostId || null,
            role: mut.body.role || null,
            anchor: mut.body.anchor || null,
            sliceTrack: mut.body.sliceTrack || null,
            extraSecrets,
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(forked, extraSecrets, 'intranet_private'), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

if (pathname === '/api/studio/sessions/authorize-continue') {
  await (async () => {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_post_only', i18nParams: {  }, error: '仅支持 POST 请求。' }); return; }
          if (!mut.requireV1Csrf()) return;
          if (await mut.rejectIfConsumerLocked('授权并续跑权限中断会话')) return;
          const target = await ctx.resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: mut.body.repo ?? mut.body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, i18nKey: 'server.error.skill_repo_not_found', i18nParams: { repo: target.notFoundRepo }, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...mut.issueNextCsrfFields() });
            return;
          }
          const requestedContinueProfile = String(mut.body.toolProfile || 'code_and_test').trim().toLowerCase();
          if (requestedContinueProfile !== 'doc_edit') {
            await ctx.assertReviewGateClear({
              record: target.targetRecord,
              repoReal: target.targetRepoReal,
              storageRoot: target.storageRoot,
              toolProfile: requestedContinueProfile,
              anchor: mut.body.anchor || null,
              mentions: Array.isArray(mut.body.mentions) ? mut.body.mentions : [],
              actionLabel: '授权升级至代码与测试（code_and_test）权限并续跑',
            });
          }
          const extraSecrets = await ctx.getExtraSecrets();
          const draftCtx = await ctx.resolveActiveDraftContext({
            storageRoot: target.storageRoot,
            requestedTrack: mut.body.track || null,
            requestedSliceId: mut.body.sliceId || mut.body.draftSliceId || null,
            allowAmbiguous: true,
          }).catch(() => null);
          const continued = await ctx.sessionRegistry.authorizeContinue({
            workspaceRoot: target.storageRoot,
            repoId: target.targetRecord?.id || null,
            homeDir: ctx.effectiveHomeDir || ctx.homeDir,
            runtimeBaseDir: ctx.runtimeBaseDir,
            sessionId: mut.body.sessionId,
            turnId: (typeof mut.body.turnId === 'string' && mut.body.turnId.trim()) ? mut.body.turnId.trim() : undefined,
            parentTxnId: mut.body.parentTxnId || null,
            toolProfile: mut.body.toolProfile || 'code_and_test',
            message: mut.body.message || '已获用户授权，请继续完成前序被拦截的执行步骤。',
            hostId: mut.body.hostId || 'auto',
            role: mut.body.role || null,
            sliceTrack: mut.body.sliceTrack || draftCtx?.track || null,
            anchor: mut.body.anchor || null,
            reviewTargets: Array.isArray(mut.body.reviewTargets) ? mut.body.reviewTargets : [],
            activeDraftOverlayDir: draftCtx?.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir || null) : null,
            draftSliceId: draftCtx?.track === 'draft' ? (draftCtx.sliceId || null) : null,
            extraSecrets,
            onTransactionCommitted: ctx.handleL2TransactionCommitted,
            onTurnFinalized: ctx.handleL3TurnFinalized,
            mockRunner: ctx.mockRunner,
          });
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(continued, extraSecrets, 'intranet_private'), ...mut.issueNextCsrfFields() });
          return;
  })();
  return true;
}

  return false;
}
