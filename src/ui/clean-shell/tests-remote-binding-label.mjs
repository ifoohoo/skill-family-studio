// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// CHG-V018-04 阶段④远端非 Node 测试脚本确定性绑定标签与本地执行入口禁用辅助

import { t } from '../../i18n.mjs';

export function isRemoteNonNodeTestFile(testFile) {
  const tf = testFile && typeof testFile === 'object' ? testFile : {};
  const path = String(tf.path || tf.name || '');
  if (tf.runtimeKind === 'node') return false;
  if (tf.remoteOnly === true || tf.remoteExecutionOnly === true) return true;
  if (tf.localExecutionAllowed === false) return true;
  if (tf.runtimeKind && tf.runtimeKind !== 'node') return true;
  return /\.(?:py|rb|java|kt|go|rs|php|cs)$/i.test(path);
}

export function resolveRemoteBindingLabel(testFile) {
  if (!isRemoteNonNodeTestFile(testFile)) return null;
  const tf = testFile && typeof testFile === 'object' ? testFile : {};
  const backendLabel = typeof tf.bindingLabel === 'string' && tf.bindingLabel.trim() ? tf.bindingLabel.trim() : '';
  if (backendLabel) return backendLabel;
  if (tf.bindingStatus === 'unique' && tf.boundTarget) return t('common.v018_remote_only_label');
  return t('common.v018_binding_ambiguous_label');
}

export function resolveRemoteBindingStatus(testFile) {
  if (!isRemoteNonNodeTestFile(testFile)) return 'not_applicable';
  const tf = testFile && typeof testFile === 'object' ? testFile : {};
  if (tf.bindingStatus === 'unique' && tf.remoteTriggerAllowed !== false) return 'unique';
  return 'ambiguous';
}

export function appendRemoteBindingBadge({ badge, target, testFile }) {
  if (!target || typeof target.append !== 'function' || typeof badge !== 'function') return null;
  const label = resolveRemoteBindingLabel(testFile);
  if (!label) return null;
  const status = resolveRemoteBindingStatus(testFile);
  const node = badge(label, status === 'unique' ? 'indigo' : 'amber', { withDot: true });
  const path = String(testFile?.path || testFile?.name || '');
  node.setAttribute('data-testid', `tests-remote-binding-${path}`);
  node.setAttribute('data-binding-status', status);
  if (status !== 'unique') node.title = t('common.v018_remote_no_local_entry');
  target.append(node);
  return node;
}

export function shouldRenderLocalExecutionEntry(testFile) {
  return !isRemoteNonNodeTestFile(testFile);
}
