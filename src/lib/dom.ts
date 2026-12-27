// DOM 工具层：文本节点遍历、单节点区间包裹、装饰还原、排除区判定。
// 规格来源：技术报告 §2 C7（排除区）、§2 C9（可还原）、§5.5（前缀 class 名）。
// 仅使用标准 DOM API，不依赖 obsidian 包。

/** C7 排除区选择器集合（元素级判定）。 */
export const EXCLUDED_SELECTOR: string = [
  // 代码
  'code',
  'pre',
  // frontmatter / 元数据
  '.frontmatter',
  '.frontmatter-container',
  '.metadata-container',
  // 表格
  'table',
  '.table-wrapper',
  // LaTeX
  '.mjx-container',
  'mjx-container',
  '.math',
  '.math-block',
  '.math-inline',
  // callout 标题行
  '.callout-title',
  '.callout-title-inner',
  '.callout-fold',
  // 内部嵌入
  '.internal-embed',
  '.markdown-embed',
  '.file-embed',
  // HTML 块与媒体
  '.html-block',
  '.markdown-html',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'canvas',
  'svg',
  'style',
  'script',
  'noscript',
  'template',
].join(',');

/** 绝对 URL 文本（http(s)、ftp、www 开头）。 */
const ABSOLUTE_URL_RE = /^(?:https?:\/\/|ftp:\/\/|www\.)\S+$/i;
/** 裸域名文本，末段必须是 2~24 位字母，避免误判 "e.g"、"U.S"。 */
const BARE_DOMAIN_RE = /^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,24}(?:\/\S*)?$/i;
/** 指向外部资源的 href。 */
const EXTERNAL_HREF_RE = /^(?:https?:|ftp:|mailto:)/i;

/** 判断一段文本本身是不是行内 URL（用于跳过纯 URL 文本节点）。 */
export function isUrlLike(text: string): boolean {
  const t = text.trim();
  if (t.length < 4) return false;
  if (ABSOLUTE_URL_RE.test(t)) return true;
  if (/\s/.test(t)) return false;
  return BARE_DOMAIN_RE.test(t);
}

/** 判断元素是否带有以 `rdx-` 开头的 class（本插件的装饰标记）。 */
export function hasRdxClass(el: Element): boolean {
  const list = el.classList;
  if (!list) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].startsWith('rdx-')) return true;
  }
  return false;
}

/** 判断元素是否为 C7 规定的排除区（含其所有祖先）。 */
export function isExcluded(el: Element): boolean {
  if (!el || el.nodeType !== 1) return false;

  // 元素自身或祖先命中排除区
  if (el.closest(EXCLUDED_SELECTOR)) return true;

  // 行内 URL：<a> 指向外部资源且可见文本就是 URL 本身
  const anchor = el.tagName === 'A' ? el : el.closest('a');
  if (anchor) {
    const href = anchor.getAttribute('href') ?? '';
    if (EXTERNAL_HREF_RE.test(href) && isUrlLike(anchor.textContent ?? '')) return true;
  }

  return false;
}

/** 判断文本节点是否应被跳过（空白、纯 URL、或位于排除区）。 */
function shouldSkipText(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (isExcluded(parent)) return true;
  const data = node.data;
  if (!data || data.trim() === '') return true;
  return isUrlLike(data);
}

/**
 * 深度优先遍历 root 下的文本节点，自动跳过 C7 排除区、空白与纯 URL 文本。
 * 顺序为文档顺序，调用方可据此拼接 offset。
 */
export function forEachTextNode(root: Node, cb: (n: Text) => void): void {
  if (!root) return;

  if (root.nodeType === 3) {
    const text = root as Text;
    if (!shouldSkipText(text)) cb(text);
    return;
  }

  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  if (!doc) return;

  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, {
    acceptNode(node: Node): number {
      return shouldSkipText(node as Text) ? 2 /* FILTER_REJECT */ : 1 /* FILTER_ACCEPT */;
    },
  });

  let current = walker.nextNode();
  while (current) {
    cb(current as Text);
    current = walker.nextNode();
  }
}

/**
 * 在单个 Text 节点内按字符偏移 [from, to) 包裹 `<span class="cls">`。
 * 越界自动裁剪；空区间或空 class 直接返回 null，不产生任何 DOM 变更。
 * 返回值：新建的 span（调用方可继续写入 inline style 等属性）；未发生包裹时返回 null。
 */
export function wrapRange(node: Text, from: number, to: number, cls: string): HTMLSpanElement | null {
  if (!node || !cls) return null;
  const doc = node.ownerDocument;
  if (!doc) return null;

  const length = node.data.length;
  const start = Math.max(0, Math.min(Math.floor(from), length));
  const end = Math.max(start, Math.min(Math.floor(to), length));
  if (end <= start) return null;

  // 先切出 [start, length)，再从中切出 [0, end - start)，剩余部分即目标区间
  let target: Text = node;
  if (start > 0) target = node.splitText(start);
  const spanLength = end - start;
  if (spanLength < target.data.length) target.splitText(spanLength);

  const span = doc.createElement('span');
  span.className = cls;
  span.setAttribute('data-rdx', 'wrap');

  const parent = target.parentNode;
  if (!parent) return null;
  parent.insertBefore(span, target);
  span.appendChild(target);
  return span;
}

/** 移除 root 内所有 `rdx-` 前缀的包裹 span 并合并相邻文本节点，还原原始 DOM。 */
export function clearWraps(root: Element): void {
  if (!root) return;

  // root 自身就是装饰节点的极端情况
  if (hasRdxClass(root) && root.parentNode) {
    const outer = root.parentNode;
    while (root.firstChild) outer.insertBefore(root.firstChild, root);
    outer.removeChild(root);
    outer.normalize();
    return;
  }

  const spans = Array.from(root.querySelectorAll('span')) as HTMLElement[];
  const dirtyParents: Node[] = [];

  for (const span of spans) {
    if (!hasRdxClass(span)) continue;
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    if (dirtyParents.indexOf(parent) < 0) dirtyParents.push(parent);
  }

  for (const parent of dirtyParents) parent.normalize();
}

/* ---------------------- 纯文本 offset ↔ DOM 节点映射 ---------------------- */

/** 一个参与排版的文本节点，以及它在纯文本流中的区间（[start, end)）。 */
export interface TextNodeRef {
  node: Text;
  /** 该节点首字符在纯文本流中的下标。 */
  start: number;
  /** 该节点末字符之后的下标（不含）。 */
  end: number;
}

/** 纯文本流与其对应的文本节点序列。 */
export interface TextRefs {
  /** 按文档顺序拼接的纯文本（保留节点内的原始字符，包括空白）。 */
  text: string;
  refs: TextNodeRef[];
}

/**
 * 按文档顺序收集 root 下的文本节点，并累加出「纯文本 offset → 文本节点」的映射。
 * 与 forEachTextNode 的区别：这里**保留纯空白节点**，因为 F3 需要逐字符还原原文的字符流
 * （空白同样是 offset 的一部分）；排除区（C7）内的文本仍然整体跳过。
 */
export function collectTextRefs(root: Node): TextRefs {
  const refs: TextNodeRef[] = [];
  let text = '';
  if (!root) return { text, refs };

  const push = (node: Text): void => {
    const data = node.data;
    if (!data) return;
    const start = text.length;
    text += data;
    refs.push({ node, start, end: start + data.length });
  };

  if (root.nodeType === 3) {
    const self = root as Text;
    const parent = self.parentElement;
    if (!parent || !isExcluded(parent)) push(self);
    return { text, refs };
  }

  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  if (!doc) return { text, refs };

  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, {
    acceptNode(node: Node): number {
      const el = (node as Text).parentElement;
      if (!el || isExcluded(el)) return 2 /* FILTER_REJECT */;
      return 1 /* FILTER_ACCEPT */;
    },
  });

  let current = walker.nextNode();
  while (current) {
    push(current as Text);
    current = walker.nextNode();
  }
  return { text, refs };
}

/** offset 在文本节点内的落点。 */
export interface TextOffsetHit {
  ref: TextNodeRef;
  /** 相对该节点起始的字符偏移。 */
  offset: number;
}

/**
 * 把纯文本 offset 映射到具体文本节点与节点内偏移。
 * offset 落在两节点交界处时返回后一节点的起点；越界返回 null。
 */
export function locateTextOffset(refs: TextNodeRef[], offset: number): TextOffsetHit | null {
  if (!refs || refs.length === 0) return null;
  if (!Number.isFinite(offset)) return null;

  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i];
    if (offset < ref.start) continue;
    if (offset < ref.end) return { ref, offset: offset - ref.start };
    // offset === ref.end：若恰为下一节点起点，交由下一节点承接
    if (offset === ref.end) {
      const next = refs[i + 1];
      if (next && next.start === offset) continue;
      return { ref, offset: ref.end - ref.start };
    }
  }
  return null;
}
