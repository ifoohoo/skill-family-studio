// @feature STU010
// @scenario S-015

export { assertSafePathWithinBase, resolveDefaultStudioPaths } from './runtime-store.mjs';

export {
  readStudioPackageVersion,
  isEphemeralNpxPath,
  resolvePersistentStudioCliPath,
  discoverNode22Executable,
  inspectAppInstallStatus,
} from './app-installer/paths.mjs';

export {
  installDesktopApp,
  uninstallDesktopApp,
} from './app-installer/install-uninstall.mjs';

export {
  launchStandaloneAppWindow,
} from './app-installer/launcher.mjs';
