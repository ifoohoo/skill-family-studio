// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-027
// @spec SPEC-STUDIO-20261225
// @feature STU005
// @feature STU022
// 阶段②需求详情轻量无框跨仓分配与上游互认登记控件。

import { resolveServerMessage, t } from '../../i18n.mjs';
import { humanizeDocumentBaseTitle } from '../../human-semantic-summary.mjs';
import { applyReadOnlyLockToButton, createDom } from './shared-dom.mjs';
import { invalidateRepoRequirementsCache } from './state-and-tree.mjs';

export function renderRequirementAlignmentInlineControl(doc, req, ctx = {}) {
  const { mk, testBtn } = createDom(doc);
  const { state, rq, curRepoId, snap, payload, writable = true, isColleagueView = false, isUnconfRepo = false } = ctx;
  const colleagueView = Boolean(
    isColleagueView
    || state?.navState?.entryRole === 'colleague'
    || state?.navState?.previewRole === 'colleague'
    || state?.navState?.consumerLockMode === 'locked_consumer',
  );
  if (!req || !rq || colleagueView || isUnconfRepo) return null;
  const reqId = req.id || req.reqId || '';
  if (!reqId) return null;
  const activePayload = payload || rq.dataByRepo?.[curRepoId] || null;
  const activeSnap = snap || state?.snap || null;
  const isPortfolioMode = Boolean(
    activePayload?.hasPortfolioAllocations
    || activePayload?.repoRole === 'portfolio'
    || activeSnap?.repoRole === 'portfolio'
    || activeSnap?.alignment?.portfolio?.present,
  );
  const isUpstreamMode = !isPortfolioMode && Boolean(
    activePayload?.hasUpstreamBindings || activeSnap?.alignment?.upstreamBindings?.present,
  );
  if (!isPortfolioMode && !isUpstreamMode) return null;
  if (isUpstreamMode && !String(req.path || req.sourcePath || '').startsWith('artifacts/')) return null;

  const activeState = state || {};
  const apiJson = typeof ctx.apiJson === 'function' ? ctx.apiJson : null;
  const apiPost = typeof ctx.apiPost === 'function' ? ctx.apiPost : null;
  const onToast = typeof ctx.onToast === 'function' ? ctx.onToast : null;
  const onRefreshRepo = typeof ctx.onRefreshRepo === 'function' ? ctx.onRefreshRepo : null;
  const triggerLoadRequirements = typeof ctx.triggerLoadRequirements === 'function' ? ctx.triggerLoadRequirements : () => {};
  const remountRequirementsIfActive = typeof ctx.remountRequirementsIfActive === 'function' ? ctx.remountRequirementsIfActive : () => {};

  const HEALTH_KEYS = {
    SYNCED: 'requirements.alignment_health_synced',
    DOWNSTREAM_DESIGN_EVOLVED: 'requirements.alignment_health_downstream_design_evolved',
    UPSTREAM_DESIGN_CHANGED: 'requirements.alignment_health_upstream_design_changed',
    UNRECIPROCATED_ALLOCATION: 'requirements.alignment_health_unreciprocated_allocation',
    TARGET_MISSING: 'requirements.alignment_health_target_missing',
    MISSING_OR_UNALLOCATED: 'requirements.alignment_health_missing_or_unallocated',
    TRACEABILITY_LOCKED: 'requirements.alignment_health_traceability_locked',
    IN_PROGRESS: 'requirements.alignment_health_in_progress',
    DISPOSED: 'requirements.alignment_health_disposed',
  };
  const HEALTH_TONES = {
    SYNCED: 'emerald',
    DOWNSTREAM_DESIGN_EVOLVED: 'amber',
    UPSTREAM_DESIGN_CHANGED: 'amber',
    UNRECIPROCATED_ALLOCATION: 'rose',
    TARGET_MISSING: 'rose',
    MISSING_OR_UNALLOCATED: 'rose',
    TRACEABILITY_LOCKED: 'indigo',
    IN_PROGRESS: 'indigo',
    DISPOSED: 'zinc',
  };
  const ROLE_KEYS = {
    primary: 'requirements.alignment_role_primary',
    supporting: 'requirements.alignment_role_supporting',
    'readonly-governance': 'requirements.alignment_role_readonly',
    readonly: 'requirements.alignment_role_readonly',
  };
  const CJK_TITLE_RE = /[\u4e00-\u9fff]/;
  const stripBareCodes = raw => String(raw || '')
    .replace(/\b(?:REQ|US|CHG|TC|SPEC)-[A-Za-z0-9-]+\b/g, ' ')
    .replace(/\bSTU\d+\b/g, ' ')
    .replace(/\b(?:S|LC)-\d+[a-z]?\b/gi, ' ')
    .replace(/\bD-WKS-\d+\b/g, ' ')
    .replace(/\bD-\d+\b/g, ' ')
    .replace(/\u00b7/g, ' ');
  const stripPathAndCodes = raw => {
    let text = stripBareCodes(raw);
    text = text.replace(/(?:^|\s)(?:\.{0,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?=\s|$)/g, ' ');
    text = text.replace(/(?:^|\s)[A-Za-z0-9_.-]+\.(?:md|json|ya?ml|mjs|js|ts|html|css)(?=\s|$)/gi, ' ');
    text = text.replace(/\.\.\//g, ' ');
    return text.replace(/\s+/g, ' ').trim();
  };
  const extractArtifactCode = (...values) => {
    for (const value of values) {
      const raw = String(value || '');
      const match = raw.match(/\b(?:REQ|US|CHG|TC|SPEC)-[A-Za-z0-9-]+\b/i)
        || raw.match(/\bD-WKS-\d+\b/i)
        || raw.match(/\bD-\d+\b/i)
        || raw.match(/\b(?:S|LC)-\d+[a-z]?\b/i)
        || raw.match(/\bSTU\d+\b/i);
      if (match) return match[0];
    }
    return '';
  };
  const resolveBoundTitle = (targetPath, targetTitle, typeLabel) => {
    const humanized = humanizeDocumentBaseTitle(targetPath || '', targetTitle || '');
    const cleaned = stripPathAndCodes(humanized);
    if (cleaned) return cleaned;
    const typeText = stripPathAndCodes(typeLabel || '');
    if (typeText && CJK_TITLE_RE.test(typeText)) return typeText;
    return t('requirements.alignment_bound_artifact_fallback');
  };
  const sanitizeRepoDisplay = raw => {
    const text = String(raw || '')
      .replace(/\.\.\//g, ' ')
      .replace(/[\\/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text;
  };
  const resolveBoundRepoDisplay = (repoId, fallbackRaw) => {
    const cachedCandidates = rq.alignmentCandidatesByRepo?.[curRepoId] || null;
    const peerRepos = Array.isArray(cachedCandidates?.peerRepos) ? cachedCandidates.peerRepos : [];
    const stateRepos = Array.isArray(activeState?.repos) ? activeState.repos : [];
    const match = peerRepos.find(p => p && String(p.repoId || p.id || '') === String(repoId || ''))
      || stateRepos.find(r => r && String(r.id || r.repoId || '') === String(repoId || ''));
    const candidate = match?.displayName || match?.name || fallbackRaw || '';
    return sanitizeRepoDisplay(candidate) || t('requirements.alignment_bound_repo_fallback');
  };
  const boundEntries = [];
  if (isPortfolioMode) {
    const allocations = Array.isArray(req.allocations) ? req.allocations : [];
    for (const alloc of allocations) {
      if (!alloc || typeof alloc !== 'object') continue;
      const code = extractArtifactCode(alloc.targetCode, alloc.targetUid, alloc.targetPath, alloc.targetTitle);
      const roleValue = String(alloc.coverageRole || 'primary');
      const roleKey = ROLE_KEYS[roleValue] ? t(ROLE_KEYS[roleValue]) : '';
      const healthCode = String(req.alignmentHealth?.code || '').toUpperCase();
      boundEntries.push({
        code,
        title: resolveBoundTitle(alloc.targetPath, alloc.targetTitle, alloc.targetTypeLabel),
        repoName: resolveBoundRepoDisplay(alloc.targetRepoId || alloc.targetRepo || '', alloc.targetRepoName || alloc.targetRepo || ''),
        roleLabel: roleKey,
        healthCode,
        healthLabel: HEALTH_KEYS[healthCode] ? t(HEALTH_KEYS[healthCode]) : '',
      });
    }
  } else if (isUpstreamMode) {
    const localUid = req.uid || `requirement:${reqId}`;
    const localPath = req.path || req.sourcePath || '';
    const upstreamBindings = Array.isArray(req.upstreamBindings) && req.upstreamBindings.length > 0
      ? req.upstreamBindings
      : (Array.isArray(activeSnap?.alignment?.upstreamBindings?.bindings)
          ? activeSnap.alignment.upstreamBindings.bindings.filter(b => b && (b.localUid === localUid || b.localPath === localPath))
          : []);
    for (const binding of upstreamBindings) {
      if (!binding || typeof binding !== 'object') continue;
      const healthCode = String(binding.health?.code || '').toUpperCase();
      boundEntries.push({
        code: extractArtifactCode(binding.upstreamCode, binding.upstreamUid, binding.upstreamPath, binding.upstreamTitle),
        title: resolveBoundTitle(binding.upstreamPath, binding.upstreamTitle, binding.upstreamTypeLabel),
        repoName: resolveBoundRepoDisplay(
          binding.upstreamRepoId || activeSnap?.alignment?.upstreamBindings?.upstreamRepoId || '',
          binding.upstreamRepoName || activeSnap?.alignment?.upstreamBindings?.upstreamRepoName || '',
        ),
        roleLabel: '',
        healthCode,
        healthLabel: HEALTH_KEYS[healthCode] ? t(HEALTH_KEYS[healthCode]) : '',
      });
    }
  }

  const container = mk('div', null, 'st-focus-stack st-req-alignment-inline');
  container.setAttribute('data-testid', `req-alignment-inline-${reqId}`);
  if (boundEntries.length > 0) {
    const boundRow = mk('div', null, 'real-repo-chip-row');
    boundRow.setAttribute('data-testid', `req-alignment-bound-list-${reqId}`);
    for (const entry of boundEntries) {
      const chip = mk('div', null, 'st-req-alignment-bound-chip');
      if (entry.code) {
        const codeBadgeEl = mk('span', entry.code, 'st-badge st-badge-zinc st-tabular st-req-id-badge');
        if (codeBadgeEl.dataset) codeBadgeEl.dataset.reqIdBadge = entry.code;
        codeBadgeEl.setAttribute('data-req-id-badge', entry.code);
        chip.append(codeBadgeEl);
      }
      chip.append(mk('span', entry.title, 'st-primary-title'));
      chip.append(mk('span', entry.repoName, 'st-muted-xs'));
      if (entry.roleLabel) chip.append(mk('span', entry.roleLabel, 'st-badge st-badge-zinc'));
      if (entry.healthLabel) {
        const tone = HEALTH_TONES[entry.healthCode] || 'zinc';
        chip.append(mk('span', entry.healthLabel, `st-badge st-badge-${tone}`));
      }
      boundRow.append(chip);
    }
    container.append(boundRow);
  }
  const panelState = rq.alignmentPanelByReqId || (rq.alignmentPanelByReqId = Object.create(null));
  const isOpen = Boolean(panelState[reqId]);
  const actionRow = mk('div', null, 'st-graph-controls');
  const toggleLabel = isOpen
    ? t('requirements.alignment_panel_collapse')
    : (boundEntries.length > 0
        ? (isPortfolioMode
            ? t('requirements.alignment_panel_update_portfolio')
            : t('requirements.alignment_panel_update_upstream'))
        : (isPortfolioMode
            ? t('requirements.alignment_panel_open_portfolio')
            : t('requirements.alignment_panel_open_upstream')));
  const toggleBtn = testBtn(toggleLabel, `req-alignment-toggle-btn-${reqId}`, 'st-btn st-btn-xs', () => {
    if (!writable) return;
    panelState[reqId] = !panelState[reqId];
    remountRequirementsIfActive();
  }, !writable);
  if (!writable) applyReadOnlyLockToButton(toggleBtn, t('requirements.readonly_locked_action_tip'));
  actionRow.append(toggleBtn);
  container.append(actionRow);
  if (!isOpen) return container;

  const candidatesByRepo = rq.alignmentCandidatesByRepo || (rq.alignmentCandidatesByRepo = Object.create(null));
  const loadingByRepo = rq.alignmentLoadingByRepo || (rq.alignmentLoadingByRepo = Object.create(null));
  const candidates = candidatesByRepo[curRepoId] || null;
  if (!candidates && !loadingByRepo[curRepoId] && apiJson) {
    loadingByRepo[curRepoId] = true;
    void Promise.resolve(apiJson(`/api/studio/alignment/candidates?repo=${encodeURIComponent(curRepoId)}`, { cache: 'no-store' }))
      .then(res => { candidatesByRepo[curRepoId] = res || { peerRepos: [], localArtifacts: [] }; })
      .catch(() => { candidatesByRepo[curRepoId] = { peerRepos: [], localArtifacts: [] }; })
      .finally(() => {
        loadingByRepo[curRepoId] = false;
        remountRequirementsIfActive();
      });
  }
  if (!candidates && loadingByRepo[curRepoId]) {
    container.append(mk('div', t('requirements.alignment_loading_candidates'), 'st-muted-xs'));
    return container;
  }
  const peerRepos = Array.isArray(candidates?.peerRepos) ? candidates.peerRepos : [];
  if (peerRepos.length === 0) {
    container.append(mk('div', t('requirements.alignment_no_peer_repos'), 'st-muted-xs'));
    return container;
  }

  const formRow = mk('div', null, 'st-graph-controls');
  const repoSelect = mk('select', null, 'st-select');
  repoSelect.setAttribute('data-testid', `req-alignment-target-repo-select-${reqId}`);
  const repoPlaceholder = mk('option', t('requirements.alignment_select_repo_placeholder'));
  repoPlaceholder.value = '';
  repoSelect.append(repoPlaceholder);
  for (const peer of peerRepos) {
    if (!peer) continue;
    const opt = mk('option', peer.displayName || peer.name || peer.repoId || '');
    opt.value = peer.repoId || '';
    repoSelect.append(opt);
  }
  const artifactSelect = mk('select', null, 'st-select');
  artifactSelect.setAttribute('data-testid', `req-alignment-target-artifact-select-${reqId}`);
  const roleSelect = mk('select', null, 'st-select');
  if (isPortfolioMode) {
    roleSelect.setAttribute('data-testid', `req-alignment-role-select-${reqId}`);
    for (const [value, label] of [
      ['primary', t('requirements.alignment_role_primary')],
      ['supporting', t('requirements.alignment_role_supporting')],
      ['readonly-governance', t('requirements.alignment_role_readonly')],
    ]) {
      const opt = mk('option', label);
      opt.value = value;
      roleSelect.append(opt);
    }
  }
  const hitlLabel = mk('label', null, 'st-graph-controls');
  const hitlCheckbox = mk('input');
  hitlCheckbox.type = 'checkbox';
  hitlCheckbox.setAttribute('data-testid', `req-alignment-hitl-checkbox-${reqId}`);
  hitlLabel.append(hitlCheckbox, mk('span', t('requirements.alignment_hitl_confirm_label')));

  let selectedRepoId = '';
  let selectedArtifactPath = '';
  let selectedArtifactUid = '';
  let currentArtifacts = [];
  const busyKey = `${curRepoId}:${reqId}`;
  const isBusy = () => Boolean(rq.alignmentBusyByKey?.[busyKey]);

  function syncSubmitDisabled() {
    if (!submitBtn) return;
    submitBtn.disabled = !writable || isBusy() || !selectedRepoId || !selectedArtifactPath || !hitlCheckbox.checked;
  }
  const renderArtifactOptions = peerRepo => {
    currentArtifacts = Array.isArray(peerRepo?.artifacts) ? peerRepo.artifacts : [];
    const placeholder = mk('option', t('requirements.alignment_select_artifact_placeholder'));
    placeholder.value = '';
    const options = [placeholder];
    for (const art of currentArtifacts) {
      if (!art) continue;
      const opt = mk('option', `${art.typeLabel || ''}：${art.title || art.code || ''}`);
      opt.value = art.path || '';
      opt.dataset.uid = art.uid || '';
      options.push(opt);
    }
    if (typeof artifactSelect.replaceChildren === 'function') artifactSelect.replaceChildren(...options);
    else {
      artifactSelect.children = [];
      artifactSelect.append(...options);
    }
    selectedArtifactPath = '';
    selectedArtifactUid = '';
  };
  renderArtifactOptions(null);

  const submitBtn = testBtn(
    isBusy() ? t('requirements.alignment_submit_busy') : t('requirements.alignment_submit_btn'),
    `req-alignment-submit-btn-${reqId}`,
    'st-btn st-btn-xs',
    async () => {
      const repoIdNow = String(repoSelect.value || selectedRepoId || '').trim();
      const artifactPathNow = String(artifactSelect.value || selectedArtifactPath || '').trim();
      const pickedArtifact = currentArtifacts.find(art => art && String(art.path || '') === artifactPathNow) || null;
      const artifactUidNow = String(pickedArtifact?.uid || selectedArtifactUid || '').trim();
      const hitlNow = Boolean(hitlCheckbox.checked);
      if (!writable || isBusy() || !repoIdNow || !artifactPathNow || !hitlNow || typeof apiPost !== 'function') return;
      rq.alignmentBusyByKey = rq.alignmentBusyByKey || Object.create(null);
      rq.alignmentBusyByKey[busyKey] = true;
      submitBtn.disabled = true;
      submitBtn.textContent = t('requirements.alignment_submit_busy');
      try {
        const body = isPortfolioMode
          ? {
              repo: curRepoId,
              mode: 'portfolio',
              reqId,
              sourceUid: req.uid || `requirement:${reqId}`,
              targetRepoId: repoIdNow,
              targetPath: artifactPathNow,
              targetUid: artifactUidNow,
              coverageRole: roleSelect.value || 'primary',
              readonlyTarget: (roleSelect.value || 'primary') === 'readonly-governance',
              hitlConfirmed: true,
            }
          : {
              repo: curRepoId,
              mode: 'upstream',
              localUid: req.uid || `requirement:${reqId}`,
              localPath: req.path || req.sourcePath,
              upstreamRepoId: repoIdNow,
              upstreamPath: artifactPathNow,
              upstreamUid: artifactUidNow,
              hitlConfirmed: true,
            };
        await apiPost('/api/studio/alignment/upsert-binding', body);
        hitlCheckbox.checked = false;
        onToast?.(t('requirements.alignment_submit_done'), { tone: 'emerald' });
        invalidateRepoRequirementsCache(activeState, curRepoId);
        triggerLoadRequirements(true);
        await onRefreshRepo?.();
      } catch (err) {
        onToast?.(resolveServerMessage(err, 'requirements.alignment_submit_failed'), { tone: 'warn' });
      } finally {
        rq.alignmentBusyByKey[busyKey] = false;
        submitBtn.textContent = t('requirements.alignment_submit_btn');
        syncSubmitDisabled();
        if (!writable) applyReadOnlyLockToButton(submitBtn, t('requirements.readonly_locked_action_tip'));
      }
    },
    true,
  );

  repoSelect.addEventListener('change', () => {
    selectedRepoId = String(repoSelect.value || '').trim();
    const peer = peerRepos.find(p => p && String(p.repoId || '') === selectedRepoId) || null;
    renderArtifactOptions(peer);
    syncSubmitDisabled();
  });
  artifactSelect.addEventListener('change', () => {
    selectedArtifactPath = String(artifactSelect.value || '').trim();
    const picked = currentArtifacts.find(art => art && String(art.path || '') === selectedArtifactPath) || null;
    selectedArtifactUid = String(picked?.uid || '').trim();
    syncSubmitDisabled();
  });
  hitlCheckbox.addEventListener('change', () => { syncSubmitDisabled(); });

  repoSelect.disabled = !writable;
  artifactSelect.disabled = !writable;
  roleSelect.disabled = !writable;
  hitlCheckbox.disabled = !writable;
  formRow.append(repoSelect, artifactSelect);
  if (isPortfolioMode) formRow.append(roleSelect);
  formRow.append(hitlLabel, submitBtn);
  container.append(formRow);
  if (!writable) applyReadOnlyLockToButton(submitBtn, t('requirements.readonly_locked_action_tip'));
  else syncSubmitDisabled();
  return container;
}
