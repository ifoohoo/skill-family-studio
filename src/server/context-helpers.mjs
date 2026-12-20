// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-027
// 服务端上下文辅助函数门面：组合仓储定位、草稿澄清与生命周期门禁子模块。

import { createRepoContextHelpers } from './context-helpers-repos.mjs';
import { createDraftAndClarifyHelpers } from './context-helpers-drafts.mjs';
import { createLifecycleGateHelpers } from './context-helpers-lifecycle.mjs';

export function createServerContextHelpers(ctx) {
  const repoHelpers = createRepoContextHelpers(ctx);
  const draftHelpers = createDraftAndClarifyHelpers(ctx);
  const lifecycleHelpers = createLifecycleGateHelpers(ctx, {
    resolveStorageRootForRecord: repoHelpers.resolveStorageRootForRecord,
    resolveActiveDraftContext: draftHelpers.resolveActiveDraftContext,
    readUnifiedClarifyStateForRoot: draftHelpers.readUnifiedClarifyStateForRoot,
  });

  return {
    rebindActiveRoot: repoHelpers.rebindActiveRoot,
    resolveStorageRootForRecord: repoHelpers.resolveStorageRootForRecord,
    resolveTargetRepoFromRequest: repoHelpers.resolveTargetRepoFromRequest,
    resolveManagedOutboundRepoTarget: repoHelpers.resolveManagedOutboundRepoTarget,
    listActiveDraftsAtRoot: draftHelpers.listActiveDraftsAtRoot,
    resolveActiveDraftContext: draftHelpers.resolveActiveDraftContext,
    syncIterationDraftMetadataAfterWrite: draftHelpers.syncIterationDraftMetadataAfterWrite,
    readUnifiedClarifyStateForRoot: draftHelpers.readUnifiedClarifyStateForRoot,
    getSlicesBoardPayload: lifecycleHelpers.getSlicesBoardPayload,
    computeTargetLifecycleBundle: lifecycleHelpers.computeTargetLifecycleBundle,
    assertThreeTruthReleaseGate: lifecycleHelpers.assertThreeTruthReleaseGate,
    assertReviewGateClear: lifecycleHelpers.assertReviewGateClear,
    resolveWorkbenchRepo: repoHelpers.resolveWorkbenchRepo,
  };
}
