// @requirement REQ-STUDIO-015
// @feature STU018
// @scenario S-023
// 富文本安全挂载与流式分块渲染门面（Facade）。

export {
  ALLOWED_URL_PROTOCOLS,
  DOMPURIFY_ALLOWED_ATTR,
  DOMPURIFY_ALLOWED_TAGS,
  DOMPURIFY_FORBID_ATTR,
  DOMPURIFY_FORBID_TAGS,
  FENCE_ENHANCE_DEBOUNCE_MS,
  fnv1aHex,
  isAllowedSafeLink,
  preloadRichTextEngine,
  renderPreservingScroll,
  sanitizeHtml,
  sanitizeHtmlStrictFallback,
} from './rich-content/sanitize.mjs';

export {
  detectBlockPackRequirement,
  segmentStreamingMarkdown,
} from './rich-content/streaming-segmenter.mjs';

export {
  createMarkdownRenderer,
  mountSanitizedHtml,
  mountSanitizedMarkdown,
  renderMarkdownToSanitizedHtml,
  stripStandaloneHtmlComments,
} from './rich-content/markdown-and-dom.mjs';

export {
  StreamingBlockRenderer,
} from './rich-content/streaming-renderer.mjs';
