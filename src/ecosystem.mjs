// @requirement REQ-STUDIO-019
// @feature STU004
// @feature STU006
// @feature STU022
// @scenario S-027

export {
  GROUP_LABELS,
  resolveGroupLabel,
} from './ecosystem/shared.mjs';

export {
  loadStudioWorkspaceConfig,
  resolveStudioScanRoots,
} from './ecosystem/workspace-config.mjs';

export {
  STUDIO_WORKSPACE_PROJECTS_PATH,
  registerStudioRepo,
  unregisterStudioRepo,
  updateStudioRepoMeta,
} from './ecosystem/workspace-projects.mjs';

export {
  checkRepoOwnsLifecycleMatrix,
  discoverStudioRepos,
  readQuickRepoMeta,
} from './ecosystem/repo-discovery.mjs';

export {
  buildRepoTestSuite,
} from './ecosystem/test-suite.mjs';

export {
  inspectProjectRepo,
} from './ecosystem/repo-inspector.mjs';

export {
  readRepoArchifyAsset,
  readRepoDocument,
} from './ecosystem/doc-reader.mjs';

export {
  listRepoDirectoryTree,
  readRepoPreviewFile,
} from './ecosystem/file-preview.mjs';
