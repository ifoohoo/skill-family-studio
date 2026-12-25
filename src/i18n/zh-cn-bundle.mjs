// @requirement REQ-STUDIO-030
// @spec SPEC-STUDIO-GUI-I18N-ZHCN-20261222

import common from '../locales/zh-CN/common.mjs';
import commonPart2 from '../locales/zh-CN/common-part2.mjs';
import commonPart3 from '../locales/zh-CN/common-part3.mjs';
import shell from '../locales/zh-CN/shell.mjs';
import tooltips from '../locales/zh-CN/tooltips.mjs';
import semantics from '../locales/zh-CN/semantics.mjs';
import dialogue from '../locales/zh-CN/dialogue.mjs';
import dialoguePart2 from '../locales/zh-CN/dialogue-part2.mjs';
import dialoguePart3 from '../locales/zh-CN/dialogue-part3.mjs';
import requirements from '../locales/zh-CN/requirements.mjs';
import requirementsPart2 from '../locales/zh-CN/requirements-part2.mjs';
import graph from '../locales/zh-CN/graph.mjs';
import orchestration from '../locales/zh-CN/orchestration.mjs';
import tests from '../locales/zh-CN/tests.mjs';
import testsPart2 from '../locales/zh-CN/tests-part2.mjs';
import release from '../locales/zh-CN/release.mjs';
import releasePart2 from '../locales/zh-CN/release-part2.mjs';
import releasePart3 from '../locales/zh-CN/release-part3.mjs';
import wizardEnv from '../locales/zh-CN/wizard-env.mjs';
import server from '../locales/zh-CN/server.mjs';
import serverPart2 from '../locales/zh-CN/server-part2.mjs';
import serverPart3 from '../locales/zh-CN/server-part3.mjs';

const MODULE_MESSAGES = [
  ['common', common],
  ['common-part2', commonPart2],
  ['common-part3', commonPart3],
  ['shell', shell],
  ['tooltips', tooltips],
  ['semantics', semantics],
  ['dialogue', dialogue],
  ['dialogue-part2', dialoguePart2],
  ['dialogue-part3', dialoguePart3],
  ['requirements', requirements],
  ['requirements-part2', requirementsPart2],
  ['graph', graph],
  ['orchestration', orchestration],
  ['tests', tests],
  ['tests-part2', testsPart2],
  ['release', release],
  ['release-part2', releasePart2],
  ['release-part3', releasePart3],
  ['wizard-env', wizardEnv],
  ['server', server],
  ['server-part2', serverPart2],
  ['server-part3', serverPart3],
];

const merged = {};
const seen = new Map();
for (const [moduleName, messages] of MODULE_MESSAGES) {
  if (!messages || typeof messages !== 'object') {
    throw new Error(`[i18n] locale module invalid: ${moduleName}`);
  }
  for (const [key, value] of Object.entries(messages)) {
    if (Object.hasOwn(merged, key)) {
      throw new Error(`[i18n] duplicate zh-CN key: ${key} (${seen.get(key)} vs ${moduleName})`);
    }
    seen.set(key, moduleName);
    merged[key] = value;
  }
}

export const ZH_CN_MESSAGES = Object.freeze(merged);
export default ZH_CN_MESSAGES;
