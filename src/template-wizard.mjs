// @feature STU008
// @scenario S-013
// Hub 模板建项向导统一薄门面出口。

export { HUB_STARTER_BLUEPRINT_TEMPLATES } from './template-wizard/blueprints.mjs';
export { resolveWizardTargetLocation } from './template-wizard/target-location.mjs';
export {
  executeStudioTemplateScaffold,
  listStudioWizardCatalog,
  previewStudioTemplateScaffold,
} from './template-wizard/scaffold-ops.mjs';
