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
 * 越界自动裁剪；空区间或空 class 直接返回，不产生任何 DOM 变更。
 */
export function wrapRange(node: Text, from: number, to: number, cls: string): void {
  if (!node || !cls) return;
  const doc = node.ownerDocument;
  if (!doc) return;

  const length = node.data.length;
  const start = Math.max(0, Math.min(Math.floor(from), length));
  const end = Math.max(start, Math.min(Math.floor(to), length));
  if (end <= start) return;

  // 先切出 [start, length)，再从中切出 [0, end - start)，剩余部分即目标区间
  let target: Text = node;
  if (start > 0) target = node.splitText(start);
  const spanLength = end - start;
  if (spanLength < target.data.length) target.splitText(spanLength);

  const span = doc.createElement('span');
  span.className = cls;
  span.setAttribute('data-rdx', 'wrap');

  const parent = target.parentNode;
  if (!parent) return;
  parent.insertBefore(span, target);
  span.appendChild(target);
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
