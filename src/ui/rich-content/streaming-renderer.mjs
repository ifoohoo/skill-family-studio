// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023
// 高频流式分块冻结渲染器（StreamingBlockRenderer）与扩展包原地增强/降级。

import { t } from '../../i18n.mjs';
import { FENCE_ENHANCE_DEBOUNCE_MS, fnv1aHex, renderPreservingScroll } from './sanitize.mjs';
import { detectBlockPackRequirement, segmentStreamingMarkdown } from './streaming-segmenter.mjs';
import { mountSanitizedMarkdown } from './markdown-and-dom.mjs';

/**
 * 高频流式分块冻结渲染器：
 * 1. 已闭合块按 `${turnId}:${index}:${fnv1aHex(raw)}` 冻结 DOM 节点引用（后续 chunk 到来保持 `===` 恒定）；
 * 2. 未闭合代码围栏复用 `<pre class="st-code-block is-streaming-fence"><code class="language-..."></code></pre>` 仅更新 `textContent`；
 * 3. 代码围栏/公式块闭合后以 100ms 防抖异步增强，未启用对应扩展包时在块底挂载 36px 柔和就地启用条。
 */
export class StreamingBlockRenderer {
  /**
   * @param {HTMLElement|object} container
   * @param {object} [options]
   */
  constructor(container, options = {}) {
    this.container = container;
    this.doc = options.doc || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    this.turnId = options.turnId || 'turn-0';
    this.debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : FENCE_ENHANCE_DEBOUNCE_MS;
    this.uiPacks = options.uiPacks || {};
    this.onEnablePack = options.onEnablePack || null;
    this.loadPackModule = options.loadPackModule || null;
    this.rendererOptions = options.rendererOptions || {};
    this.scrollContainer = options.scrollContainer || null;

    this.frozenNodeMap = new Map();
    this.blockRecords = new Map();
    this.debounceTimers = new Map();
    this.enhancedKeys = new Set();
    this.tailSlotEl = null;
    this.tailFencePreEl = null;
    this.tailFenceCodeEl = null;
    this.lastClosedKeys = [];
  }

  setUiPacks(packsMap) {
    this.uiPacks = packsMap || {};
  }

  _isPackReady(packId) {
    const p = this.uiPacks?.[packId];
    return Boolean(p && p.installed === true && p.enabled === true);
  }

  _mk(tag, text, cls) {
    const el = this.doc.createElement(tag);
    if (text !== undefined && text !== null) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  }

  _buildPackPromptBar(packMeta, isReady) {
    const bar = this._mk('div', null, `inline-pack-bar${isReady ? ' ready' : ''}`);
    bar.style.height = '36px';
    bar.style.minHeight = '36px';
    bar.style.maxHeight = '36px';
    if (isReady) {
      bar.setAttribute('data-testid', `inline-pack-enabled-bar-${packMeta.packId}`);
      bar.append(
        this._mk('span', t('requirements.enabled_packmeta_title_packmeta_license_current', { title: packMeta.title, license: packMeta.license }), 'inline-pack-desc'),
      );
      return bar;
    }
    bar.setAttribute('data-testid', `inline-pack-enable-bar-${packMeta.packId}`);
    const info = this._mk(
      'span',
      `${packMeta.title} | ${packMeta.license} | ${packMeta.sizeHint}`,
      'inline-pack-desc',
    );
    const btn = this._mk('button', t('requirements.enable'), 'pill-btn primary inline-pack-btn');
    btn.type = 'button';
    btn.setAttribute('data-testid', `inline-pack-enable-btn-${packMeta.packId}`);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = t('requirements.enable_ui_3010');
      try {
        if (typeof this.onEnablePack === 'function') {
          await this.onEnablePack(packMeta.packId);
        }
        await this.rehydratePack(packMeta.packId);
      } catch {
        btn.disabled = false;
        btn.textContent = t('requirements.retry_enable');
      }
    });
    bar.append(info, btn);
    return bar;
  }

  _scheduleEnhancement(blockKey) {
    if (this.enhancedKeys.has(blockKey)) return;
    const prev = this.debounceTimers.get(blockKey);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(blockKey);
      void this._runEnhanceBlock(blockKey);
    }, this.debounceMs);
    this.debounceTimers.set(blockKey, timer);
  }

  async _runEnhanceBlock(blockKey, packModOverride = null) {
    const rec = this.blockRecords.get(blockKey);
    if (!rec || !rec.packMeta) return;
    if (!this._isPackReady(rec.packMeta.packId)) return;
    const packId = rec.packMeta.packId;
    try {
      let packMod = packModOverride;
      if (!packMod && typeof this.loadPackModule === 'function') {
        packMod = await this.loadPackModule(packId);
      }
      renderPreservingScroll(this.scrollContainer, () => {
        rec.bodyEl.setAttribute('data-enhanced-pack', packId);
        if (typeof packMod?.enhanceBlock === 'function') {
          packMod.enhanceBlock(rec.bodyEl, rec.block, this.doc);
        } else {
          rec.bodyEl.className = `${rec.bodyEl.className || 'st-md-block-body'} is-pack-enhanced`.trim();
        }
        if (rec.packBarSlotEl) {
          rec.packBarSlotEl.replaceChildren(this._buildPackPromptBar(rec.packMeta, true));
        }
      });
      this.enhancedKeys.add(blockKey);
    } catch {
      // 扩展包加载异常静默降级回原净化视图，绝不白屏
    }
  }

  _createFrozenBlockNode(blockKey, block) {
    const wrapper = this._mk('div', null, 'st-md-block');
    wrapper.setAttribute('data-block-id', blockKey);
    wrapper.setAttribute('data-block-kind', block.kind);
    if (block.lang) wrapper.setAttribute('data-lang', block.lang);

    const bodyEl = this._mk('div', null, 'st-md-block-body');
    mountSanitizedMarkdown(bodyEl, block.raw, { ...this.rendererOptions, doc: this.doc });
    wrapper.append(bodyEl);

    const packMeta = detectBlockPackRequirement(block);
    let packBarSlotEl = null;
    if (packMeta) {
      packBarSlotEl = this._mk('div', null, 'st-md-pack-slot');
      if (this._isPackReady(packMeta.packId)) {
        wrapper.append(packBarSlotEl);
        this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl, packMeta });
        this._scheduleEnhancement(blockKey);
      } else {
        packBarSlotEl.append(this._buildPackPromptBar(packMeta, false));
        wrapper.append(packBarSlotEl);
        this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl, packMeta });
      }
    } else {
      this.blockRecords.set(blockKey, { blockKey, block, wrapper, bodyEl, packBarSlotEl: null, packMeta: null });
    }
    return wrapper;
  }

  /**
   * 启用或升级扩展包后，原地升级本容器内全部已闭合匹配块。
   * @param {string} packId
   * @param {object} [packMod]
   */
  async rehydratePack(packId, packMod = null) {
    if (!this.uiPacks[packId]) {
      this.uiPacks[packId] = { packId, installed: true, enabled: true };
    } else {
      this.uiPacks[packId].installed = true;
      this.uiPacks[packId].enabled = true;
    }
    const jobs = [];
    for (const [blockKey, rec] of this.blockRecords.entries()) {
      if (rec.packMeta?.packId === packId) {
        jobs.push(this._runEnhanceBlock(blockKey, packMod));
      }
    }
    await Promise.all(jobs);
  }

  /**
   * 停用或卸载扩展包后，清理增强状态并原地显示 36px 启用条，保留全部消息正文。
   * @param {string} packId
   */
  downgradePack(packId) {
    if (this.uiPacks[packId]) {
      this.uiPacks[packId].enabled = false;
    }
    renderPreservingScroll(this.scrollContainer, () => {
      for (const [blockKey, rec] of this.blockRecords.entries()) {
        if (rec.packMeta?.packId !== packId) continue;
        this.enhancedKeys.delete(blockKey);
        rec.bodyEl.setAttribute('data-enhanced-pack', '');
        mountSanitizedMarkdown(rec.bodyEl, rec.block.raw, { ...this.rendererOptions, doc: this.doc });
        if (rec.packBarSlotEl) {
          rec.packBarSlotEl.replaceChildren(this._buildPackPromptBar(rec.packMeta, false));
        }
      }
    });
  }

  /**
   * 增量刷新流式 Markdown 正文；保证已闭合块 DOM 节点引用 === 恒定，不打断用户选中和滚动位。
   * @param {string} fullText
   * @param {{ isFinal?: boolean }} [opts]
   */
  update(fullText, { isFinal = false } = {}) {
    if (!this.container || !this.doc) return { closedCount: 0, hasTail: false };

    const { closedBlocks, tailBlock } = segmentStreamingMarkdown(fullText, isFinal);
    return renderPreservingScroll(this.scrollContainer, () => {
      const desiredClosedNodes = [];
      const desiredClosedKeys = [];

      for (const blk of closedBlocks) {
        const blockKey = `${this.turnId}:${blk.index}:${fnv1aHex(blk.raw)}`;
        let node = this.frozenNodeMap.get(blockKey);
        if (!node) {
          node = this._createFrozenBlockNode(blockKey, blk);
          this.frozenNodeMap.set(blockKey, node);
        }
        desiredClosedNodes.push(node);
        desiredClosedKeys.push(blockKey);
      }

      // 计算最长前缀恒定区：凡已在容器前端就位的冻结块，物理零改动、零重排
      const curChildren = Array.from(this.container.children || []);
      let prefixMatch = 0;
      while (
        prefixMatch < desiredClosedNodes.length
        && prefixMatch < curChildren.length
        && curChildren[prefixMatch] === desiredClosedNodes[prefixMatch]
      ) {
        prefixMatch += 1;
      }

      if (prefixMatch === 0 && curChildren.length === 0) {
        if (desiredClosedNodes.length > 0) this.container.append(...desiredClosedNodes);
      } else if (prefixMatch < desiredClosedNodes.length || (!tailBlock && this.tailSlotEl && curChildren.includes(this.tailSlotEl))) {
        // 移除 prefixMatch 之后的非冻结尾部，保留 [0..prefixMatch-1] 冻结节点引用不变
        for (let idx = curChildren.length - 1; idx >= prefixMatch; idx -= 1) {
          const rmNode = curChildren[idx];
          if (typeof rmNode?.remove === 'function') rmNode.remove();
          else if (Array.isArray(this.container.children)) this.container.children.splice(idx, 1);
        }
        for (let idx = prefixMatch; idx < desiredClosedNodes.length; idx += 1) {
          this.container.append(desiredClosedNodes[idx]);
        }
      }

      if (tailBlock) {
        if (!this.tailSlotEl) {
          this.tailSlotEl = this._mk('div', null, 'st-md-tail-slot');
          this.tailSlotEl.setAttribute('data-testid', 'streaming-tail-slot');
        }
        const curAfterClosed = Array.from(this.container.children || []);
        if (!curAfterClosed.includes(this.tailSlotEl)) {
          this.container.append(this.tailSlotEl);
        }

        if (tailBlock.kind === 'fenced_code' && !tailBlock.closed) {
          const lang = tailBlock.lang || 'text';
          if (!this.tailFencePreEl || !this.tailFenceCodeEl) {
            this.tailFencePreEl = this._mk('pre', null, 'st-code-block is-streaming-fence');
            this.tailFenceCodeEl = this._mk('code', '', `language-${lang}`);
            this.tailFencePreEl.append(this.tailFenceCodeEl);
            this.tailSlotEl.replaceChildren(this.tailFencePreEl);
          } else {
            const slots = Array.from(this.tailSlotEl.children || []);
            if (slots[0] !== this.tailFencePreEl) {
              this.tailSlotEl.replaceChildren(this.tailFencePreEl);
            }
          }
          this.tailFencePreEl.setAttribute('data-lang', lang);
          this.tailFenceCodeEl.className = `language-${lang}`;
          this.tailFenceCodeEl.textContent = tailBlock.body ?? '';
        } else {
          this.tailFencePreEl = null;
          this.tailFenceCodeEl = null;
          mountSanitizedMarkdown(this.tailSlotEl, tailBlock.raw, { ...this.rendererOptions, doc: this.doc });
        }
      } else if (this.tailSlotEl) {
        if (typeof this.tailSlotEl.remove === 'function') {
          this.tailSlotEl.remove();
        } else if (Array.isArray(this.container.children)) {
          const idx = this.container.children.indexOf(this.tailSlotEl);
          if (idx >= 0) this.container.children.splice(idx, 1);
        }
        this.tailFencePreEl = null;
        this.tailFenceCodeEl = null;
      }

      this.lastClosedKeys = desiredClosedKeys;
      return {
        closedCount: desiredClosedNodes.length,
        hasTail: Boolean(tailBlock),
        closedKeys: desiredClosedKeys,
      };
    });
  }

  destroy() {
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
  }
}
