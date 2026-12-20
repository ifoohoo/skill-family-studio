// @requirement REQ-STUDIO-026
// @feature STU027
// @scenario S-032
// @design design-studio-ui-architecture
// 业务实名关系多选器（动态解析目标类型与中文标签）与需求台账“高级手工编辑”折叠菜单

import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { createDom } from './shared-dom.mjs';

const EXPLICIT_FIELD_TYPES = Object.freeze({
  parent_requirement: ['requirement'], related_requirements: ['requirement'],
  related_stories: ['user_story', 'story'], related_user_stories: ['user_story', 'story'],
  related_features: ['feature'], related_scenarios: ['scenario'], related_decisions: ['decision'],
  related_specs: ['spec'], carried_into: ['spec'], related_design_docs: ['design', 'design_doc'],
  related_designs: ['design', 'design_doc'], related_domain_models: ['domain_model'],
  related_contracts: ['api_contract', 'ui_contract', 'cli_contract', 'data_contract', 'contract'],
  related_api_contracts: ['api_contract'], related_ui_contracts: ['ui_contract'],
  related_cli_contracts: ['cli_contract'], related_data_contracts: ['data_contract'],
  related_skills: ['agent_skill', 'skill'],
  related_agent_skills: ['agent_skill', 'skill'],
  related_tests: ['test', 'e2e_test', 'test_plan', 'skill_test_plan'],
  related_test_plans: ['skill_test_plan', 'test_plan'],
  related_skill_test_plans: ['skill_test_plan', 'test_plan'],
  related_e2e_tests: ['e2e_test'],
  verified_by: ['e2e_test', 'test_plan', 'test', 'scenario'],
});

const DEFAULT_TYPE_LABELS = Object.freeze({
  requirement: '需求', user_story: '用户故事', story: '用户故事', feature: '功能特性',
  scenario: '验收场景', decision: '架构决策', spec: '实施规格', design: '设计文档',
  design_doc: '设计文档', domain_model: '领域模型', api_contract: '接口契约',
  ui_contract: '界面契约', cli_contract: '命令行契约', data_contract: '数据契约',
  contract: '契约文档', skill: '技能定义', agent_skill: '智能体技能定义',
  test_plan: '测试计划', skill_test_plan: '技能测试计划', e2e_test: '端到端测试', test: '测试用例',
});

function singularVariants(stem) {
  const s = String(stem || '').toLowerCase().trim();
  const out = new Set([s]);
  if (s.endsWith('_docs')) out.add(s.slice(0, -5));
  if (s.endsWith('_doc')) out.add(s.slice(0, -4));
  if (s.endsWith('ies') && s.length > 3) out.add(`${s.slice(0, -3)}y`);
  if (/(?:ses|ches|shes|xes)$/.test(s)) out.add(s.slice(0, -2));
  if (s.endsWith('s') && s.length > 1) out.add(s.slice(0, -1));
  return out;
}

function matchDynamicTypes(fieldName, creatableTypes, existingByType) {
  const raw = String(fieldName || '').trim().toLowerCase();
  if (!raw) return [];
  const stripped = raw.replace(/^(parent_|related_|carried_into_|verified_by_|upstream_|downstream_)/, '');
  const variants = new Set([...singularVariants(raw), ...singularVariants(stripped)]);
  const pool = [...creatableTypes.map(c => String(c?.type || '').trim()).filter(Boolean), ...Object.keys(existingByType || {})];
  const matched = [];
  const seen = new Set();
  for (const t of pool) {
    const low = t.toLowerCase();
    if (!seen.has(t) && (variants.has(low) || variants.has(`${low}_doc`) || variants.has(`${low}_docs`))) {
      seen.add(t); matched.push(t);
    }
  }
  return matched;
}

const humanizeFieldToken = raw => String(raw || '').replace(/[_-]+/g, ' ').trim();
const formatCandTip = c => `${c.title} (${c.id}${c.path ? ` | ${c.path}` : ''})`;

export function resolveRelationFieldMeta(fieldName, artifactMeta = {}) {
  const key = String(fieldName || '').trim();
  const creatableTypes = Array.isArray(artifactMeta?.creatableTypes) ? artifactMeta.creatableTypes : [];
  const existingByType = artifactMeta?.existingArtifactsByType || {};
  const displayNameByType = new Map(
    creatableTypes.filter(c => c?.type && c?.displayName).map(c => [String(c.type), String(c.displayName)]),
  );
  const targetTypes = Array.isArray(EXPLICIT_FIELD_TYPES[key])
    ? [...EXPLICIT_FIELD_TYPES[key]]
    : matchDynamicTypes(key, creatableTypes, existingByType);

  let label = '';
  const isMultiContract = key === 'related_contracts'
    || (targetTypes.length >= 2 && targetTypes.every(t => t.includes('contract')));
  if (isMultiContract) {
    label = '关联接口与数据契约';
  } else {
    const displayName = targetTypes.map(t => displayNameByType.get(t)).find(Boolean)
      || targetTypes.map(t => DEFAULT_TYPE_LABELS[t]).find(Boolean) || '';
    if (displayName) {
      label = key.startsWith('parent_') ? `所属${displayName}`
        : (key === 'carried_into' ? `承接至${displayName}` : (key === 'verified_by' ? `验证${displayName}` : `关联${displayName}`));
    } else {
      label = key.startsWith('parent_') ? `所属 ${humanizeFieldToken(key.slice(7))}`
        : (key.startsWith('related_') ? `关联 ${humanizeFieldToken(key.slice(8))}` : `关联字段 ${humanizeFieldToken(key) || key}`);
    }
  }

  const candidates = [];
  const seenIds = new Set();
  for (const t of targetTypes) {
    for (const it of (Array.isArray(existingByType[t]) ? existingByType[t] : [])) {
      const id = String(it?.id || it?.uid || '').trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      const path = String(it?.path || '');
      candidates.push({
        id, uid: String(it?.uid || ''), type: String(it?.type || t),
        title: humanizeDocumentBaseTitle(path, it?.title || '') || it?.title || id, path,
      });
    }
  }
  return { fieldName: key, label, targetTypes, candidates };
}

function parseIdList(valueText) {
  const seen = new Set();
  const out = [];
  for (const part of String(valueText || '').split(/[,;\n，；]+/)) {
    const id = part.trim();
    if (id && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

export function renderBusinessRelationMultiPicker(doc, {
  fieldName, label, valueText = '', candidates = [], writable = true, onChange,
} = {}) {
  const { mk } = createDom(doc);
  const safeCandidates = Array.isArray(candidates) ? candidates : [];
  const candByKey = new Map();
  for (const c of safeCandidates) {
    if (c?.id) candByKey.set(c.id, c);
    if (c?.uid) candByKey.set(c.uid, c);
  }
  const findCand = id => {
    if (candByKey.has(id)) return candByKey.get(id);
    const bare = String(id).includes(':') ? String(id).split(':').pop() : '';
    return bare && candByKey.has(bare) ? candByKey.get(bare) : null;
  };

  let selectedIds = parseIdList(valueText);
  let isOpen = false, syncingHidden = false, searchInp = null, dropdown = null;
  const root = mk('div', null, 'st-field st-rel-picker-field');
  root.setAttribute('data-testid', `artifact-edit-rel-picker-${fieldName}`);
  const hiddenInp = mk('input');
  hiddenInp.type = 'hidden'; hiddenInp.value = selectedIds.join(', ');
  hiddenInp.setAttribute('data-testid', `artifact-edit-rel-${fieldName}`);
  const chipsWrap = mk('div', null, 'st-rel-selected-chips');
  root.append(mk('span', label || fieldName, 'st-field-label'), hiddenInp, chipsWrap);

  const emitChange = () => {
    const commaVal = selectedIds.join(', ');
    syncingHidden = true; hiddenInp.value = commaVal; syncingHidden = false;
    onChange?.(commaVal);
  };

  const renderChips = () => {
    chipsWrap.replaceChildren();
    if (selectedIds.length === 0) { chipsWrap.append(mk('span', '暂未关联', 'st-muted-xs')); return; }
    for (const id of selectedIds) {
      const cand = findCand(id);
      const chipTitle = cand?.title || id;
      const chip = mk('span', null, 'st-badge st-badge-indigo st-rel-chip');
      chip.dataset.relId = id;
      chip.title = cand ? formatCandTip(cand) : id;
      chip.append(mk('span', chipTitle, 'st-rel-chip-label'));
      if (writable) {
        const rmBtn = mk('button', '×', 'st-rel-chip-remove');
        rmBtn.type = 'button';
        rmBtn.setAttribute('aria-label', `移除 ${chipTitle}`);
        rmBtn.setAttribute('data-testid', `artifact-edit-rel-remove-${fieldName}-${id}`);
        rmBtn.addEventListener('click', ev => {
          ev.preventDefault?.(); ev.stopPropagation?.();
          selectedIds = selectedIds.filter(x => x !== id);
          emitChange(); renderChips(); if (dropdown) renderDropdown();
        });
        chip.append(rmBtn);
      }
      chipsWrap.append(chip);
    }
  };

  const renderDropdown = () => {
    if (!dropdown) return;
    dropdown.replaceChildren();
    if (!isOpen) { dropdown.hidden = true; return; }
    const q = String(searchInp?.value || '').trim().toLowerCase();
    const matches = safeCandidates.filter(c => (
      !selectedIds.some(id => id === c.id || (c.uid && id === c.uid))
      && (!q || `${c.title || ''} ${c.id || ''} ${c.path || ''}`.toLowerCase().includes(q))
    )).slice(0, 8);
    dropdown.hidden = false;
    if (matches.length === 0) {
      dropdown.append(mk('div', safeCandidates.length === 0 ? '暂无可选条目' : '暂无匹配的未关联条目', 'st-muted-xs st-rel-dropdown-empty'));
      return;
    }
    for (const cand of matches) {
      const optBtn = mk('button', null, 'st-rel-option');
      optBtn.type = 'button'; optBtn.dataset.relId = cand.id;
      optBtn.setAttribute('data-testid', `artifact-edit-rel-option-${fieldName}-${cand.id}`);
      optBtn.title = formatCandTip(cand);
      optBtn.append(mk('span', cand.title, 'st-rel-option-title'), mk('span', cand.id, 'st-muted-xs st-tabular st-rel-option-sub'));
      optBtn.addEventListener('mousedown', ev => { ev.preventDefault?.(); });
      optBtn.addEventListener('click', ev => {
        ev.preventDefault?.(); ev.stopPropagation?.();
        if (!selectedIds.includes(cand.id)) selectedIds = [...selectedIds, cand.id];
        if (searchInp) searchInp.value = '';
        emitChange(); renderChips(); renderDropdown();
      });
      dropdown.append(optBtn);
    }
  };

  if (writable) {
    const searchWrap = mk('div', null, 'st-rel-search-wrap');
    searchInp = mk('input', null, 'st-input st-rel-search-input');
    searchInp.type = 'text'; searchInp.placeholder = '按业务标题或关键词搜索添加…';
    searchInp.setAttribute('data-testid', `artifact-edit-rel-search-${fieldName}`);
    dropdown = mk('div', null, 'st-rel-dropdown');
    dropdown.setAttribute('data-testid', `artifact-edit-rel-dropdown-${fieldName}`);
    dropdown.hidden = true;
    const openMenu = () => { isOpen = true; renderDropdown(); };
    for (const evName of ['focus', 'click', 'input']) searchInp.addEventListener(evName, openMenu);
    searchInp.addEventListener('keydown', ev => { if (ev.key === 'Escape') { isOpen = false; renderDropdown(); } });
    searchInp.addEventListener('blur', () => { isOpen = false; renderDropdown(); });
    searchWrap.append(searchInp, dropdown); root.append(searchWrap);
  }
  const syncFromHidden = () => {
    if (syncingHidden) return;
    selectedIds = parseIdList(hiddenInp.value); onChange?.(selectedIds.join(', '));
    renderChips(); if (dropdown) renderDropdown();
  };
  hiddenInp.addEventListener('input', syncFromHidden);
  hiddenInp.addEventListener('change', syncFromHidden);
  renderChips(); return root;
}

export function renderLedgerAdvancedEditMenu(doc, {
  state, rq, writable, isUnconfRepo, artifactMetaConfigured, activeDrawerKind,
  onToggleCreate, onToggleDownstream, onToggleEdit,
} = {}) {
  if (
    !writable || isUnconfRepo || state?.uiPersona === 'colleague' || state?.consumerLocked
    || state?.navState?.entryRole === 'colleague' || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer'
  ) return null;
  const { mk, testBtn } = createDom(doc);
  const details = mk('details', null, 'st-advanced-edit-menu');
  details.setAttribute('data-testid', 'ledger-advanced-edit-menu');
  if (rq?.createFormOpen || activeDrawerKind === 'create' || activeDrawerKind === 'edit') details.open = true;
  details.append(mk('summary', '高级手工编辑 ▾'));
  const controls = mk('div', null, 'st-graph-controls');
  controls.append(testBtn(rq?.createFormOpen ? '收起新增表单' : '＋ 新增需求', 'req-create-open-btn', `st-btn st-btn-xs${rq?.createFormOpen ? ' is-active' : ''}`, () => onToggleCreate?.()));
  if (artifactMetaConfigured !== false) {
    controls.append(
      testBtn(activeDrawerKind === 'create' ? '收起下游新建' : '＋ 新建下游制品', 'stage2-open-downstream-btn', `st-btn st-btn-xs${activeDrawerKind === 'create' ? ' is-active' : ''}`, () => onToggleDownstream?.()),
      testBtn(activeDrawerKind === 'edit' ? '收起制品编辑' : '编辑已有制品', 'stage2-open-artifact-edit-btn', `st-btn st-btn-xs${activeDrawerKind === 'edit' ? ' is-active' : ''}`, () => onToggleEdit?.()),
    );
  }
  details.append(controls);
  return details;
}
