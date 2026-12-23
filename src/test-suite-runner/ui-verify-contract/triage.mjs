// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// HEAD 参考基线与当前契约差异分诊：纯收紧 Class B 与非纯收紧 Class A。

import {
  CAPACITY_REQUIRED_FIELDS,
  canonicalJson,
  isNonEmptyString,
  isPlainObject,
  normalizeHex,
} from './shared.mjs';

// ---------------------------------------------------------------------------
// 5. 差异分诊（Class B 纯收紧 vs Class A）
// ---------------------------------------------------------------------------

function emptyContractSnapshot() {
  return {
    entropyVariantRegistry: [],
    uiCapacityContract: [],
    exemptions: [],
    activeProbeRules: [],
  };
}

function contractSnapshotFrom(contract) {
  const c = contract || {};
  return {
    entropyVariantRegistry: Array.isArray(c.entropyVariantRegistry) ? c.entropyVariantRegistry : [],
    uiCapacityContract: Array.isArray(c.uiCapacityContract) ? c.uiCapacityContract : [],
    exemptions: Array.isArray(c.exemptions) ? c.exemptions : [],
    activeProbeRules: Array.isArray(c.activeProbeRules) ? c.activeProbeRules : [],
  };
}

function baselineContractSnapshot(baseline) {
  if (!isPlainObject(baseline)) return emptyContractSnapshot();
  return {
    entropyVariantRegistry: Array.isArray(baseline.entropy_variant_registry) ? baseline.entropy_variant_registry : [],
    uiCapacityContract: Array.isArray(baseline.ui_capacity_contract) ? baseline.ui_capacity_contract : [],
    exemptions: Array.isArray(baseline.exemptions) ? baseline.exemptions : [],
    activeProbeRules: Array.isArray(baseline.active_probe_rules) ? baseline.active_probe_rules : [],
  };
}

function indexBy(array, key) {
  const map = new Map();
  for (const item of Array.isArray(array) ? array : []) {
    if (isPlainObject(item) && isNonEmptyString(item[key])) map.set(item[key], item);
  }
  return map;
}

function cardinalityMaxIncreased(before, after) {
  if (before === after) return true;
  if (before === 'unbounded') return false;
  if (after === 'unbounded') return true;
  if (typeof before !== 'number' || typeof after !== 'number') return false;
  return after > before;
}

function isArraySubset(current, baseline) {
  if (!Array.isArray(current) || !Array.isArray(baseline)) return false;
  const baselineSet = new Set(baseline.map(item => canonicalJson(item)));
  return current.every(item => baselineSet.has(canonicalJson(item)));
}

function sameKeys(a, b) {
  const ka = Object.keys(a || {}).sort();
  const kb = Object.keys(b || {}).sort();
  return ka.length === kb.length && ka.every((key, idx) => key === kb[idx]);
}

export function classifyContractTightening({
  baseline = null,
  currentContract,
  baselineGateCodeDigest = null,
  currentGateCodeDigest = null,
} = {}) {
  const before = baselineContractSnapshot(baseline);
  const after = contractSnapshotFrom(currentContract);
  const classAReasons = [];

  if (baselineGateCodeDigest && currentGateCodeDigest && normalizeHex(baselineGateCodeDigest) !== normalizeHex(currentGateCodeDigest)) {
    classAReasons.push('gate_code_digest_changed');
  }
  const changed = {
    entropyVariantRegistry: canonicalJson(before.entropyVariantRegistry) !== canonicalJson(after.entropyVariantRegistry),
    uiCapacityContract: canonicalJson(before.uiCapacityContract) !== canonicalJson(after.uiCapacityContract),
    exemptions: canonicalJson(before.exemptions) !== canonicalJson(after.exemptions),
    activeProbeRules: canonicalJson(before.activeProbeRules) !== canonicalJson(after.activeProbeRules),
  };

  if (changed.entropyVariantRegistry) classAReasons.push('entropy_variant_registry_changed');

  // ui_capacity_contract
  const beforeRegions = indexBy(before.uiCapacityContract, 'regionId');
  const afterRegions = indexBy(after.uiCapacityContract, 'regionId');
  const activeInStatesChanged = [];
  for (const regionId of beforeRegions.keys()) {
    if (!afterRegions.has(regionId)) classAReasons.push(`capacity_region_removed:${regionId}`);
  }
  for (const regionId of afterRegions.keys()) {
    if (!beforeRegions.has(regionId)) classAReasons.push(`capacity_region_added:${regionId}`);
  }
  for (const [regionId, beforeRegion] of beforeRegions) {
    const afterRegion = afterRegions.get(regionId);
    if (!afterRegion) continue;
    if (canonicalJson(beforeRegion.activeInStates) !== canonicalJson(afterRegion.activeInStates)) {
      activeInStatesChanged.push(regionId);
      classAReasons.push(`active_in_states_changed:${regionId}`);
    }
    for (const field of CAPACITY_REQUIRED_FIELDS) {
      if (field === 'activeInStates' || field === 'cardinality' || field === 'textEntropy') continue;
      if (canonicalJson(beforeRegion[field]) !== canonicalJson(afterRegion[field])) {
        classAReasons.push(`capacity_field_changed:${regionId}:${field}`);
      }
    }
    if (beforeRegion.cardinality || afterRegion.cardinality) {
      if (!sameKeys(beforeRegion.cardinality, afterRegion.cardinality)) {
        classAReasons.push(`capacity_cardinality_keys_changed:${regionId}`);
      } else {
        if (beforeRegion.cardinality.min !== afterRegion.cardinality.min) {
          classAReasons.push(`capacity_cardinality_min_changed:${regionId}`);
        }
        if (!cardinalityMaxIncreased(beforeRegion.cardinality.max, afterRegion.cardinality.max)) {
          classAReasons.push(`capacity_cardinality_max_relaxed_or_narrowed:${regionId}`);
        }
        if (!(typeof afterRegion.cardinality.stressAt === 'number'
          && typeof beforeRegion.cardinality.stressAt === 'number'
          && afterRegion.cardinality.stressAt >= beforeRegion.cardinality.stressAt)) {
          classAReasons.push(`capacity_cardinality_stress_at_narrowed:${regionId}`);
        }
      }
    }
    if (beforeRegion.textEntropy || afterRegion.textEntropy) {
      if (!sameKeys(beforeRegion.textEntropy, afterRegion.textEntropy)) {
        classAReasons.push(`capacity_text_entropy_keys_changed:${regionId}`);
      } else {
        for (const key of Object.keys(beforeRegion.textEntropy)) {
          const b = beforeRegion.textEntropy[key];
          const a = afterRegion.textEntropy[key];
          if (!(typeof a === 'number' && typeof b === 'number' && a >= b)) {
            classAReasons.push(`capacity_text_entropy_narrowed:${regionId}:${key}`);
          }
        }
      }
    }
  }

  // exemptions: 删除或缩小范围属于纯收紧
  if (changed.exemptions) {
    const beforeExemptions = indexBy(before.exemptions, 'exemptionId');
    const afterExemptions = indexBy(after.exemptions, 'exemptionId');
    for (const id of afterExemptions.keys()) {
      if (!beforeExemptions.has(id)) classAReasons.push(`exemption_added:${id}`);
    }
    for (const [id, beforeItem] of beforeExemptions) {
      const afterItem = afterExemptions.get(id);
      if (!afterItem) continue; // 删除豁免 = 收紧
      if (canonicalJson(beforeItem) === canonicalJson(afterItem)) continue;
      const beforeKeys = Object.keys(beforeItem).sort();
      const afterKeys = Object.keys(afterItem).sort();
      if (beforeKeys.length !== afterKeys.length || beforeKeys.some((key, idx) => key !== afterKeys[idx])) {
        classAReasons.push(`exemption_shape_changed:${id}`);
        continue;
      }
      let shrinkOk = true;
      for (const key of beforeKeys) {
        if (canonicalJson(beforeItem[key]) === canonicalJson(afterItem[key])) continue;
        if (Array.isArray(beforeItem[key]) && Array.isArray(afterItem[key]) && isArraySubset(afterItem[key], beforeItem[key])) {
          continue;
        }
        shrinkOk = false;
        break;
      }
      if (!shrinkOk) classAReasons.push(`exemption_scope_changed:${id}`);
    }
  }

  // active_probe_rules: 仅允许已有 deferred 候选探针切为 active
  if (changed.activeProbeRules) {
    const beforeRules = indexBy(before.activeProbeRules, 'ruleId');
    const afterRules = indexBy(after.activeProbeRules, 'ruleId');
    for (const ruleId of afterRules.keys()) {
      if (!beforeRules.has(ruleId)) classAReasons.push(`probe_rule_added:${ruleId}`);
    }
    for (const ruleId of beforeRules.keys()) {
      if (!afterRules.has(ruleId)) classAReasons.push(`probe_rule_removed:${ruleId}`);
    }
    for (const [ruleId, beforeRule] of beforeRules) {
      const afterRule = afterRules.get(ruleId);
      if (!afterRule) continue;
      if (beforeRule.tier !== afterRule.tier) {
        classAReasons.push(`probe_rule_tier_changed:${ruleId}`);
        continue;
      }
      if (beforeRule.status !== afterRule.status) {
        if (!(beforeRule.status === 'deferred' && afterRule.status === 'active')) {
          classAReasons.push(`probe_rule_status_changed:${ruleId}:${beforeRule.status}->${afterRule.status}`);
          continue;
        }
        const beforeRest = { ...beforeRule };
        const afterRest = { ...afterRule };
        delete beforeRest.uncoveredReason;
        delete afterRest.uncoveredReason;
        delete beforeRest.status;
        delete afterRest.status;
        if (canonicalJson(beforeRest) !== canonicalJson(afterRest)) {
          classAReasons.push(`probe_rule_fields_changed:${ruleId}`);
        }
      } else if (canonicalJson(beforeRule) !== canonicalJson(afterRule)) {
        classAReasons.push(`probe_rule_fields_changed:${ruleId}`);
      }
    }
  }

  const reasons = [...new Set(classAReasons)];
  const anyContractChanged = Object.values(changed).some(Boolean);
  return {
    classification: reasons.length === 0 ? 'class-b' : 'class-a',
    changed: anyContractChanged,
    reasons: reasons.length === 0 ? (anyContractChanged ? ['pure_tightening'] : ['no_contract_change']) : reasons,
    activeInStatesChanged,
  };
}

export function computeContractRelaxationDiff({
  baseline = null,
  currentContract,
  baselineGateCodeDigest = null,
  currentGateCodeDigest = null,
} = {}) {
  const before = baselineContractSnapshot(baseline);
  const after = contractSnapshotFrom(currentContract);
  const beforeRegions = indexBy(before.uiCapacityContract, 'regionId');
  const afterRegions = indexBy(after.uiCapacityContract, 'regionId');
  const capacityRegionsAdded = [];
  const capacityRegionsRemoved = [];
  const capacityRegionsChanged = [];
  for (const regionId of afterRegions.keys()) {
    if (!beforeRegions.has(regionId)) capacityRegionsAdded.push(regionId);
  }
  for (const regionId of beforeRegions.keys()) {
    if (!afterRegions.has(regionId)) capacityRegionsRemoved.push(regionId);
  }
  for (const [regionId, beforeRegion] of beforeRegions) {
    const afterRegion = afterRegions.get(regionId);
    if (!afterRegion) continue;
    const fields = Object.keys({ ...beforeRegion, ...afterRegion })
      .sort()
      .filter(field => canonicalJson(beforeRegion[field]) !== canonicalJson(afterRegion[field]));
    if (fields.length > 0) {
      capacityRegionsChanged.push({
        regionId,
        fields,
        activeInStatesChanged: fields.includes('activeInStates'),
      });
    }
  }
  const beforeExemptions = indexBy(before.exemptions, 'exemptionId');
  const afterExemptions = indexBy(after.exemptions, 'exemptionId');
  const exemptionsAdded = [...afterExemptions.keys()].filter(id => !beforeExemptions.has(id)).sort();
  const exemptionsRemoved = [...beforeExemptions.keys()].filter(id => !afterExemptions.has(id)).sort();
  const exemptionsModified = [...afterExemptions.keys()]
    .filter(id => beforeExemptions.has(id) && canonicalJson(beforeExemptions.get(id)) !== canonicalJson(afterExemptions.get(id)))
    .sort();
  const beforeRules = indexBy(before.activeProbeRules, 'ruleId');
  const afterRules = indexBy(after.activeProbeRules, 'ruleId');
  const probesAdded = [...afterRules.keys()].filter(id => !beforeRules.has(id)).sort();
  const probesRemoved = [...beforeRules.keys()].filter(id => !afterRules.has(id)).sort();
  const probesChanged = [...afterRules.keys()]
    .filter(id => beforeRules.has(id))
    .filter(id => canonicalJson(beforeRules.get(id)) !== canonicalJson(afterRules.get(id)))
    .sort()
    .map(ruleId => ({
      ruleId,
      fromStatus: beforeRules.get(ruleId)?.status ?? null,
      toStatus: afterRules.get(ruleId)?.status ?? null,
      before: beforeRules.get(ruleId),
      after: afterRules.get(ruleId),
    }));
  return {
    gateCodeDigestChanged: Boolean(
      baselineGateCodeDigest
      && currentGateCodeDigest
      && normalizeHex(baselineGateCodeDigest) !== normalizeHex(currentGateCodeDigest),
    ),
    entropyVariantRegistryChanged: canonicalJson(before.entropyVariantRegistry) !== canonicalJson(after.entropyVariantRegistry),
    capacityRegionsAdded: capacityRegionsAdded.sort(),
    capacityRegionsRemoved: capacityRegionsRemoved.sort(),
    capacityRegionsChanged: capacityRegionsChanged.sort((a, b) => a.regionId.localeCompare(b.regionId)),
    exemptionsAdded,
    exemptionsRemoved,
    exemptionsModified,
    probesAdded,
    probesRemoved,
    probesChanged,
  };
}
