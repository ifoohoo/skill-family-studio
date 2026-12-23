// @requirement REQ-STUDIO-009
// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU012
// @feature STU014
// @feature STU022
// @scenario S-015
// @scenario S-017
// @scenario S-019
// @scenario S-027
// 聚焦规则向导与环境配置弹窗门面（Facade）。

export {
  FOCUS_THEATER_TILES,
  FOCUS_WIZARD_STEPS,
  createInitialFocusState,
} from './focus-wizard/shared.mjs';

export {
  mountFocusStepper,
} from './focus-wizard/theater-and-stepper.mjs';

export {
  mountFocusWizardView,
} from './focus-wizard/wizard-shell.mjs';

export {
  captureEnvPopoverDraft,
  formatEnvPillLabel,
  formatHostShortName,
  mountEnvironmentPopover,
} from './focus-wizard/env-popover.mjs';
