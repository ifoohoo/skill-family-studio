// @feature STU008
// @scenario S-013

import {
  createStatusBadgeNode,
} from './tri-shell-state.mjs';

function mkEl(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
}

function shortDigest(hex, len = 20) {
  if (typeof hex !== 'string' || !hex) return '—';
  return hex.length > len ? `${hex.slice(0, len)}…` : hex;
}

export function mountTemplateWizardPanel(host, {
  catalog,
  writable = true,
  doc = document,
  apiJson,
  onCreated = null,
  onCancel = null,
  isModal = false,
} = {}) {
  host.replaceChildren();
  const root = mkEl(doc, 'section', null, 'st-wizard-panel');
  root.dataset.testid = 'studio-template-wizard';
  if (isModal) {
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '从模板新建项目');
  }

  const templates = Array.isArray(catalog?.templates) ? catalog.templates : [];
  const softwareTemplates = Array.isArray(catalog?.softwareTemplates) ? catalog.softwareTemplates : [];
  const licensingProfiles = Array.isArray(catalog?.licensingProfiles) ? catalog.licensingProfiles : [];

  const wizState = {
    templateKind: 'skill',
    templateId: templates[0]?.id || 'triage-validate-review-hitl',
    projectId: 'my-domain-skill',
    projectName: '示例领域技能族',
    parentDir: catalog?.defaultParentDir || '..',
    licensingKey: licensingProfiles[0]?.key || 'open-source/default',
    seedArtifactGraph: true,
    initGitRepo: true,
    registerInStudio: true,
    hitlChecked: false,
    preview: null,
    previewLoading: false,
    errorMsg: '',
    submitting: false,
  };

  const headBar = mkEl(doc, 'div', null, 'st-card st-wizard-hero');
  const headLeft = mkEl(doc, 'div');
  const titleRow = mkEl(doc, 'div', null, 'st-graph-controls');
  titleRow.append(
    mkEl(doc, 'span', '模板起步', 'st-badge st-badge-indigo'),
    mkEl(doc, 'h3', '从模板新建项目', 'st-lc-detail-title'),
    mkEl(doc, 'span', `工程骨架规范 v${catalog?.foundationVersion || '0.39.2'}`, 'st-badge st-badge-emerald'),
  );
  headLeft.append(
    titleRow,
    mkEl(
      doc,
      'p',
      '支持一键创建技能族项目或通用软件工程项目，仅允许写入空目录并经摘要确认后原子落盘。',
      'st-muted-xs',
    ),
  );
  headBar.append(headLeft);
  if (isModal && typeof onCancel === 'function') {
    const closeBtn = mkEl(doc, 'button', '关闭', 'st-btn');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => onCancel());
    headBar.append(closeBtn);
  }
  root.append(headBar);

  const mainGrid = mkEl(doc, 'div', null, 'st-wizard-grid');
  const leftCol = mkEl(doc, 'div', null, 'st-card st-wizard-col');
  const rightCol = mkEl(doc, 'div', null, 'st-card st-wizard-col');

  const triggerPreview = async () => {
    if (typeof apiJson !== 'function') return;
    const [licId, licVariant] = String(wizState.licensingKey || 'open-source/default').split('/');
    wizState.previewLoading = true;
    wizState.errorMsg = '';
    wizState.hitlChecked = false;
    renderRightPreview();
    try {
      const res = await apiJson('/api/studio/wizard/preview', {
        method: 'POST',
        body: JSON.stringify({
          templateKind: wizState.templateKind,
          templateId: wizState.templateId,
          projectId: wizState.projectId.trim(),
          projectName: wizState.projectName.trim(),
          parentDir: wizState.parentDir.trim() || '..',
          licensingProfile: licId || 'open-source',
          licensingVariant: licVariant || 'default',
          seedArtifactGraph: wizState.seedArtifactGraph,
          initGitRepo: wizState.initGitRepo,
        }),
      });
      wizState.preview = res;
    } catch (err) {
      wizState.preview = null;
      wizState.errorMsg = err?.message || '生成预览失败';
    } finally {
      wizState.previewLoading = false;
      renderRightPreview();
    }
  };

  const renderLeftForm = () => {
    leftCol.replaceChildren();
    const isSoftware = wizState.templateKind === 'software';
    if (softwareTemplates.length > 0) {
      const kindBar = mkEl(doc, 'div', null, 'st-graph-controls');
      kindBar.dataset.testid = 'wizard-kind-switch';
      const mkKindBtn = (kindVal, labelText, testId) => {
        const b = mkEl(doc, 'button', labelText, `st-btn st-btn-xs${wizState.templateKind === kindVal ? ' is-active' : ''}`);
        b.type = 'button';
        b.dataset.testid = testId;
        b.addEventListener('click', () => {
          if (wizState.templateKind === kindVal) return;
          wizState.templateKind = kindVal;
          if (kindVal === 'software') {
            wizState.templateId = softwareTemplates[0]?.id || 'software-web-starter';
            if (wizState.projectId === 'my-domain-skill') wizState.projectId = 'my-web-app';
            if (wizState.projectName === '示例领域技能族') wizState.projectName = '示例业务软件项目';
          } else {
            wizState.templateId = templates[0]?.id || 'triage-validate-review-hitl';
            if (wizState.projectId === 'my-web-app') wizState.projectId = 'my-domain-skill';
            if (wizState.projectName === '示例业务软件项目') wizState.projectName = '示例领域技能族';
          }
          wizState.preview = null;
          wizState.hitlChecked = false;
          renderLeftForm();
          triggerPreview();
        });
        return b;
      };
      kindBar.append(
        mkKindBtn('skill', '技能族项目', 'wizard-kind-skill-btn'),
        mkKindBtn('software', '软件工程项目（通用开发）', 'wizard-kind-software-btn'),
      );
      leftCol.append(kindBar);
    }

    leftCol.append(mkEl(doc, 'h4', isSoftware ? '① 选择软件工程起步骨架' : '① 选择起步编排蓝图模板', 'st-stb-subtitle'));

    const activeTemplates = isSoftware ? softwareTemplates : templates;
    const tplList = mkEl(doc, 'div', null, 'st-wizard-tpl-list');
    for (const tpl of activeTemplates) {
      const active = wizState.templateId === tpl.id;
      const card = mkEl(doc, 'button', null, `st-wizard-tpl-card${active ? ' is-selected' : ''}`);
      card.type = 'button';
      card.dataset.templateId = tpl.id;
      const top = mkEl(doc, 'div', null, 'st-repo-opt-head');
      top.append(
        mkEl(doc, 'strong', tpl.title),
        mkEl(doc, 'span', tpl.badge || '模板', active ? 'st-badge st-badge-indigo' : 'st-badge st-badge-zinc'),
      );
      card.append(
        top,
        mkEl(doc, 'div', tpl.summary || '', 'st-muted-xs'),
        mkEl(doc, 'div', `适用场景：${tpl.recommendedFor || (isSoftware ? '通用软件工程' : '通用技能族')}`, 'st-wizard-rec-line'),
      );
      card.addEventListener('click', () => {
        wizState.templateId = tpl.id;
        renderLeftForm();
        triggerPreview();
      });
      tplList.append(card);
    }
    leftCol.append(tplList);

    leftCol.append(mkEl(doc, 'h4', isSoftware ? '② 填写项目身份与空目标位置' : '② 填写项目身份、许可画像与空目标位置', 'st-stb-subtitle'));
    const formGrid = mkEl(doc, 'div', null, 'st-wizard-form-grid');

    const mkInputField = (label, key, placeholder, testId) => {
      const wrap = mkEl(doc, 'label', null, 'st-field');
      wrap.append(mkEl(doc, 'span', label, 'st-field-label'));
      const inp = mkEl(doc, 'input', null, 'st-input');
      inp.value = wizState[key] || '';
      inp.placeholder = placeholder;
      inp.disabled = !writable;
      if (testId) inp.dataset.testid = testId;
      inp.addEventListener('input', () => {
        wizState[key] = inp.value;
        wizState.preview = null;
        wizState.hitlChecked = false;
        renderRightPreview();
      });
      wrap.append(inp);
      return wrap;
    };

    const projectIdField = mkInputField(
      isSoftware ? '项目目录标识（小写英文与连字符）*' : '产品短标识（小写英文与连字符，勿加 -workspace 后缀）*',
      'projectId',
      isSoftware ? '例如：order-portal' : '例如：cost-audit-helper',
      'wizard-project-id',
    );
    const projectIdHint = mkEl(
      doc,
      'span',
      isSoftware
        ? '系统将在指定父目录下创建同名空文件夹，并自动写入对应技术栈骨架与领域追溯配置。'
        : '仅填写不带 -workspace 后缀的产品短标识；系统会自动落盘为 <projectId>-workspace 目录，并对应私有父仓 <owner>/<projectId>-workspace 与公开插件仓 <owner>/<projectId>。',
      'st-muted-xs',
    );
    projectIdHint.dataset.testid = 'wizard-project-id-hint';
    projectIdField.append(projectIdHint);

    formGrid.append(
      projectIdField,
      mkInputField('项目中文名称 *', 'projectName', isSoftware ? '例如：订单管理后台' : '例如：成本合规辅助技能族', 'wizard-project-name'),
      mkInputField('父目录路径（相对当前工作区）*', 'parentDir', '默认 .. （同级目录新建空文件夹）', 'wizard-parent-dir'),
    );

    if (!isSoftware) {
      const licField = mkEl(doc, 'label', null, 'st-field');
      licField.style.gridColumn = '1 / -1';
      licField.append(mkEl(doc, 'span', '开源/商业许可画像', 'st-field-label'));
      const licSel = mkEl(doc, 'select', null, 'st-input');
      licSel.disabled = !writable;
      licSel.dataset.testid = 'wizard-licensing-select';
      for (const lp of licensingProfiles) {
        const opt = mkEl(doc, 'option', `${lp.label}（署名：${(lp.authors || []).join(' / ')}）`);
        opt.value = lp.key;
        if (lp.key === wizState.licensingKey) opt.selected = true;
        licSel.append(opt);
      }
      const licSelText = () => String(licSel.options?.[licSel.selectedIndex]?.textContent || '');
      const licHint = mkEl(doc, 'span', `当前许可画像：${licSelText()}`, 'st-muted-xs');
      licHint.dataset.testid = 'wizard-licensing-hint';
      licSel.title = licSelText();
      licSel.addEventListener('change', () => {
        wizState.licensingKey = licSel.value;
        licSel.title = licSelText();
        licHint.textContent = `当前许可画像：${licSel.title}`;
        triggerPreview();
      });
      licField.append(licSel, licHint);
      formGrid.append(licField);
    }
    leftCol.append(formGrid);

    const optStack = mkEl(doc, 'div', null, 'st-wizard-check-stack');
    const mkCheck = (key, labelText, testId) => {
      const lbl = mkEl(doc, 'label', null, 'st-wizard-check-row');
      const cb = mkEl(doc, 'input');
      cb.type = 'checkbox';
      cb.checked = Boolean(wizState[key]);
      cb.disabled = !writable;
      if (testId) cb.dataset.testid = testId;
      cb.addEventListener('change', () => {
        wizState[key] = cb.checked;
        if (key === 'seedArtifactGraph' || key === 'initGitRepo') triggerPreview();
      });
      lbl.append(cb, mkEl(doc, 'span', labelText));
      return lbl;
    };
    optStack.append(
      mkCheck(
        'seedArtifactGraph',
        isSoftware
          ? '同步初始化项目领域画像与最小追溯图谱配置（推荐，创建后立即可管理需求、图谱与门禁）'
          : '同步初始化最小 artifact-graph 制品图谱种子并执行闭世界重锁（推荐，创建后可直接审阅图谱）',
        'wizard-seed-graph',
      ),
      ...(isSoftware ? [mkCheck('initGitRepo', '同步在新建目录执行纯本地 git init（零远端操作，便于后续验证与交付概览）', 'wizard-init-git')] : []),
      mkCheck('registerInStudio', '创建完成后自动挂载至当前 Studio 工作台项目列表并切换视图', 'wizard-auto-register'),
    );
    leftCol.append(optStack);

    const previewBtnRow = mkEl(doc, 'div', null, 'st-graph-controls');
    const prevBtn = mkEl(doc, 'button', '预览将创建什么（不会写入磁盘）', 'st-btn');
    prevBtn.type = 'button';
    prevBtn.dataset.testid = 'wizard-preview-btn';
    prevBtn.addEventListener('click', () => triggerPreview());
    previewBtnRow.append(prevBtn);
    leftCol.append(previewBtnRow);
  };

  const renderRightPreview = () => {
    rightCol.replaceChildren();
    rightCol.append(mkEl(doc, 'h4', '③ 创建前确认（不会改动现有文件）', 'st-stb-subtitle'));

    if (wizState.previewLoading) {
      rightCol.append(mkEl(doc, 'p', '正在计算将创建的文件与内容摘要…', 'st-muted-xs'));
      return;
    }

    if (wizState.errorMsg) {
      const errBox = mkEl(doc, 'div', wizState.errorMsg, 'st-guard-error');
      errBox.dataset.testid = 'wizard-error-banner';
      rightCol.append(errBox);
    }

    const pv = wizState.preview;
    if (!pv) {
      rightCol.append(
        mkEl(
          doc,
          'p',
          '修改左侧项目标识或模板后，点击「预览将创建什么」即可查看完整拟生成文件清单与目标空目录状态。',
          'st-muted-xs',
        ),
      );
      return;
    }

    const summaryStrip = mkEl(doc, 'div', null, 'st-stb-kpi-grid');
    const targetOk = Boolean(pv.target?.ready);
    for (const [k, v, tone] of [
      ['将创建到哪里', targetOk ? `可安全创建 (${pv.target.displayPath})` : `非空或不可用 (${pv.target?.state})`, targetOk ? 'emerald' : 'rose'],
      ['将创建文件', `${pv.counts?.totalFiles ?? 0} 个文件`, 'indigo'],
      ['平台配置 / 项目文件', `受管 ${pv.counts?.foundationManaged ?? 0} | 手写 ${pv.counts?.handwritten ?? 0}`, 'zinc'],
      ['内容校验摘要', `sha256:${shortDigest(pv.planDigest, 16)}`, 'indigo'],
    ]) {
      const item = mkEl(doc, 'div', null, `st-stb-kpi-item is-${tone}`);
      item.append(mkEl(doc, 'div', k, 'st-muted-xs'));
      if (k === '目标路径状态') item.append(createStatusBadgeNode(doc, v, tone, { withDot: true }));
      else item.append(mkEl(doc, 'div', v, 'st-stb-kpi-val'));
      summaryStrip.append(item);
    }
    rightCol.append(summaryStrip);

    const isSoftwarePv = pv.templateKind === 'software' || wizState.templateKind === 'software';
    const wsDir = pv.workspaceDirName
      || pv.target?.workspaceDirName
      || pv.repositoryConventions?.workspaceDirName
      || (pv.project?.projectId ? (isSoftwarePv ? pv.project.projectId : `${pv.project.projectId}${'-workspace'}`) : '');
    const privRepo = pv.repositoryConventions?.privateWorkspaceRepo || (wsDir ? `<owner>/${wsDir}` : '');
    const pubRepo = pv.repositoryConventions?.publicMirrorRepo || (pv.project?.projectId ? `<owner>/${pv.project.projectId}` : '');
    if (wsDir || privRepo || pubRepo) {
      const repoBox = mkEl(doc, 'div', null, 'st-lc-probe-box');
      repoBox.dataset.testid = 'wizard-repo-conventions';
      repoBox.append(
        mkEl(doc, 'strong', isSoftwarePv ? `拟创建工程目录：${wsDir}` : `拟创建工作区目录与双仓坐标：${wsDir}`),
        mkEl(
          doc,
          'div',
          isSoftwarePv
            ? `领域画像：${(pv.template?.profileSpecs || []).join(' + ') || '通用工程'} | 本地 Git：${pv.initGitRepo !== false ? '同步初始化' : '暂不初始化'}`
            : `私有开发父仓：${privRepo} | 公开镜像/插件仓：${pubRepo}`,
          'st-lc-probe-source st-tabular',
        ),
      );
      rightCol.append(repoBox);
    }

    if (pv.template?.blueprintDigestSha256) {
      const bpBar = mkEl(doc, 'div', null, 'st-lc-probe-box');
      bpBar.append(
        mkEl(doc, 'strong', `已绑定编排蓝图：${pv.template.title}`),
        mkEl(doc, 'div', `蓝图校验摘要：sha256:${shortDigest(pv.template.blueprintDigestSha256, 20)}`, 'st-lc-probe-source st-tabular'),
      );
      rightCol.append(bpBar);
    }

    const filesFold = mkEl(doc, 'details', null, 'st-page-diagnostics-fold');
    filesFold.dataset.testid = 'wizard-files-preview-details';
    filesFold.append(mkEl(doc, 'summary', `查看拟生成文件清单（共 ${(pv.files || []).length} 项）`, 'st-muted-xs'));
    const tblWrap = mkEl(doc, 'div', null, 'st-wizard-file-scroll');
    const tbl = mkEl(doc, 'table', null, 'st-stb-table');
    const thead = mkEl(doc, 'thead');
    const hr = mkEl(doc, 'tr');
    for (const h of ['拟生成相对路径', '文件类别', '来源层', '内容校验前缀']) {
      hr.append(mkEl(doc, 'th', h));
    }
    thead.append(hr);
    const tbody = mkEl(doc, 'tbody');
    for (const f of pv.files || []) {
      const tr = mkEl(doc, 'tr');
      const srcLabel = f.source === 'foundation-scaffold'
        ? '官方工程骨架'
        : (f.source === 'software-starter' ? '软件起步骨架' : (f.source === 'workbench-profile-apply' ? '领域画像配置' : '蓝图与图谱种子'));
      tr.append(
        mkEl(doc, 'td', f.path, 'st-tabular'),
        mkEl(doc, 'td', f.fileClass === 'managed' ? '受管配置' : '手写源文件'),
        mkEl(doc, 'td', srcLabel),
        mkEl(doc, 'td', shortDigest(f.sha256, 14), 'st-tabular'),
      );
      tbody.append(tr);
    }
    tbl.append(thead, tbody);
    tblWrap.append(tbl);
    filesFold.append(tblWrap);
    rightCol.append(filesFold);

    const hitlBox = mkEl(doc, 'div', null, 'st-wizard-hitl-box');
    const hitlLabel = mkEl(doc, 'label', null, 'st-wizard-check-row');
    const hitlCb = mkEl(doc, 'input');
    hitlCb.type = 'checkbox';
    hitlCb.checked = wizState.hitlChecked;
    hitlCb.disabled = !writable || !targetOk || wizState.submitting;
    hitlCb.dataset.testid = 'wizard-hitl-checkbox';
    const submitBtn = mkEl(
      doc,
      'button',
      wizState.submitting ? '正在执行脚手架与版本锁对齐…' : '确认创建项目骨架',
      'st-btn st-btn-primary',
    );
    submitBtn.type = 'button';
    submitBtn.disabled = !writable || !targetOk || !wizState.hitlChecked || wizState.submitting;
    submitBtn.dataset.testid = 'wizard-submit-btn';

    hitlCb.addEventListener('change', () => {
      wizState.hitlChecked = hitlCb.checked;
      submitBtn.disabled = !writable || !targetOk || !wizState.hitlChecked || wizState.submitting;
    });
    hitlLabel.append(
      hitlCb,
      mkEl(
        doc,
        'span',
        `【人工确认】我已核对目标空路径 (${pv.target.displayPath}) 与预演摘要 sha256:${shortDigest(pv.planDigest, 16)}，确认授权在本地创建骨架。`,
      ),
    );

    submitBtn.addEventListener('click', async () => {
      if (!wizState.hitlChecked || !pv?.planDigest) return;
      const [licId, licVariant] = String(wizState.licensingKey || 'open-source/default').split('/');
      wizState.submitting = true;
      wizState.errorMsg = '';
      renderRightPreview();
      try {
        const csrf = await apiJson('/api/studio/driver/csrf', {
          headers: { 'X-Studio-Request': '1' },
        });
        const created = await apiJson('/api/studio/wizard/scaffold', {
          method: 'POST',
          body: JSON.stringify({
            templateKind: wizState.templateKind,
            templateId: wizState.templateId,
            projectId: wizState.projectId.trim(),
            projectName: wizState.projectName.trim(),
            parentDir: wizState.parentDir.trim() || '..',
            licensingProfile: licId || 'open-source',
            licensingVariant: licVariant || 'default',
            seedArtifactGraph: wizState.seedArtifactGraph,
            initGitRepo: wizState.initGitRepo,
            registerInStudio: wizState.registerInStudio,
            expectedPlanDigest: pv.planDigest,
            hitlConfirmed: true,
            csrfToken: csrf.token,
          }),
        });
        await onCreated?.(created);
      } catch (err) {
        wizState.errorMsg = err?.message || '创建项目骨架失败';
        wizState.submitting = false;
        renderRightPreview();
      }
    });

    const actRow = mkEl(doc, 'div', null, 'st-graph-controls');
    actRow.style.justifyContent = 'flex-end';
    if (isModal && typeof onCancel === 'function') {
      const cBtn = mkEl(doc, 'button', '取消', 'st-btn');
      cBtn.type = 'button';
      cBtn.addEventListener('click', () => onCancel());
      actRow.append(cBtn);
    }
    actRow.append(submitBtn);
    hitlBox.append(hitlLabel, actRow);
    rightCol.append(hitlBox);
  };

  renderLeftForm();
  renderRightPreview();
  mainGrid.append(leftCol, rightCol);
  root.append(mainGrid);
  host.append(root);

  triggerPreview();
}

export async function openTemplateWizardModal({
  writable = true,
  doc = document,
  apiJson,
  onCreated = null,
} = {}) {
  doc.getElementById('st-wizard-modal')?.remove();
  const backdrop = mkEl(doc, 'div', null, 'st-modal-backdrop');
  backdrop.id = 'st-wizard-modal';
  const modalShell = mkEl(doc, 'div', null, 'st-card st-modal st-wizard-modal');
  modalShell.append(mkEl(doc, 'p', '正在加载 Foundation 许可画像与 Hub 模板目录…', 'st-muted-xs'));
  backdrop.append(modalShell);
  const closeBackdrop = () => {
    doc.removeEventListener('keydown', onEscClose);
    backdrop.remove();
  };
  const onEscClose = ev => {
    if (ev.key === 'Escape') {
      ev.preventDefault?.();
      closeBackdrop();
    }
  };
  doc.addEventListener('keydown', onEscClose);
  backdrop.addEventListener('click', ev => {
    if (ev.target === backdrop) closeBackdrop();
  });
  doc.body.append(backdrop);

  try {
    const catalog = await apiJson('/api/studio/wizard/catalog');
    mountTemplateWizardPanel(modalShell, {
      catalog,
      writable,
      doc,
      apiJson,
      isModal: true,
      onCancel: closeBackdrop,
      onCreated: async created => {
        closeBackdrop();
        await onCreated?.(created);
      },
    });
  } catch (err) {
    modalShell.replaceChildren(
      mkEl(doc, 'div', `加载模板向导失败：${err?.message || '未知错误'}`, 'st-guard-error'),
    );
  }
}
