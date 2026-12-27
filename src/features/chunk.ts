// F3 意群「块级阶梯缩进」（VSTF）—— DOM 渲染层
// 规格来源：技术报告 §4（STAGE 3 layout）、§5.3（F3 意群断句）、§2 C3 / C9。
// 设计要点（与旧版「行内插 <br>」的差异）：
//   1. 不再插入任何 <br>。断行改由块内 `<span class="rdx-vstf-line" style="display:block; ...">`
//      承担：display:block 的 span 天然产生硬断行，缩进由 padding-left 承担。
//   2. 容器始终是 span 且**嵌套在原 <p> 内部**——禁止用 <div> 替换 <p>（p 不能含 div，
//      会让 HTML 非法并让清理变复杂）。
//   3. 切分算法：按断点 offset 把段落内的 childNodes 分组；跨断点的纯文本节点先 splitText 切断，
//      然后整段搬运进对应的行容器。**禁止拆散 / 重建 F1 / F2 / F5 已生成的 span**：
//      若断点落在元素节点内部（span 跨越断点），该 span 整体留在上一行，断点顺延到下一个子节点起点。
//   4. 只搬运节点、不改写任何字符；clearChunk 移除行容器并 unwrap 子节点后 normalize，
//      DOM 与未开启 F3 时等价（C9）。
// 规划层（断点 / 层级 / 切块计划）已上移到 src/lib/vstf.ts，本文件只负责 DOM。

import { collectTextRefs } from '../lib/dom';
import type { VstfBreak, VstfLine } from '../lib/vstf';
import {
  RuleBreakProvider,
  VSTF_LEVEL_ATTR,
  VSTF_LEVEL_VAR,
  VSTF_LINE_CLASS,
  VSTF_STEP_PX,
  linesFromBreaks,
  planVstfLines,
} from '../lib/vstf';
import type { ChunkSettings } from '../lib/types';

// 规划层向后兼容导出（原有单测 / 调用方仍可从本模块取到）。
export { planChunkBreaks } from '../lib/vstf';
export type { ChunkPlan } from '../lib/vstf';

/** 旧版行内断行元素的 class（仅用于清理历史 DOM，不再新增）。 */
const LEGACY_BR_CLASS = 'rdx-br';
/** 旧版断行元素的归属标记。 */
const LEGACY_BR_MARK = 'chunk';

/** 段落级容器：意群切分以段落为单位（不跨块，避免把行容器建到段落交界处）。 */
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, figcaption, dd, dt';

/** 段落内某个直接子节点覆盖的文本区间（offset 相对段落纯文本流）。 */
interface ChildRange {
  child: ChildNode;
  start: number;
  end: number;
}

/* ------------------------------ 结构工具 ------------------------------ */

/** 段落级容器候选：过滤掉包含其它候选块的祖先（避免 li > p 重复处理）。 */
function collectBlocks(root: HTMLElement): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
  if (root.matches && root.matches(BLOCK_SELECTOR)) all.unshift(root);

  const set = new Set<HTMLElement>(all);
  const out: HTMLElement[] = [];
  for (let i = 0; i < all.length; i += 1) {
    const block = all[i];
    let parent = block.parentElement;
    let nested = false;
    while (parent) {
      if (set.has(parent)) {
        nested = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (!nested) out.push(block);
  }
  return out;
}

/**
 * 计算段落每个直接子节点覆盖的文本区间。
 * 依据 collectTextRefs（与 F1 / F2 / F5 使用同一套 offset 基准），把文本节点的
 * 「顶级祖先（parentNode === block）」合并成一段区间。
 */
function childRanges(block: HTMLElement): ChildRange[] {
  const ranges: ChildRange[] = [];
  const { refs } = collectTextRefs(block);
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i];
    let node: Node | null = ref.node;
    while (node && node.parentNode !== block) node = node.parentNode;
    if (!node) continue;
    const last = ranges[ranges.length - 1];
    if (last && last.child === (node as ChildNode)) {
      last.end = ref.end;
      continue;
    }
    ranges.push({ child: node as ChildNode, start: ref.start, end: ref.end });
  }
  return ranges;
}

/** 创建一行阶梯容器：display:block 的 span + data 层级 + CSS 变量 + padding-left 缩进。 */
function createLineElement(doc: Document, level: number): HTMLElement {
  const line = doc.createElement('span');
  line.className = VSTF_LINE_CLASS;
  line.setAttribute(VSTF_LEVEL_ATTR, String(level));
  line.setAttribute(
    'style',
    `display: block; padding-left: ${level * VSTF_STEP_PX}px; ${VSTF_LEVEL_VAR}: ${level}`
  );
  return line;
}

/* ------------------------------ 切块 ------------------------------ */

/**
 * 按行区间把段落的 childNodes 分组搬进阶梯行容器。
 * 返回是否发生了切分（false 表示该块无需 / 无法切分）。
 */
function splitBlockIntoLines(block: HTMLElement, lines: VstfLine[]): boolean {
  const doc = block.ownerDocument;
  if (!doc || lines.length <= 1) return false;

  const ranges = childRanges(block);
  if (ranges.length === 0) return false;

  /** 行首节点 → 层级（节点作为新行起点的标记）。 */
  const levelByNode = new Map<ChildNode, number>();
  /** 需要在纯文本节点内部切断的位置（从后往前执行，保证相对偏移有效）。 */
  const pendingSplits: Array<{ node: Text; local: number; offset: number }> = [];
  const levelByOffset = new Map<number, number>();

  for (let i = 1; i < lines.length; i += 1) {
    const offset = lines[i].from;
    const level = lines[i].level;
    levelByOffset.set(offset, level);

    // 情况 A：断点恰好落在某个直接子节点的起点 —— 直接以该节点为新行起点。
    let atStart: ChildRange | null = null;
    for (let k = 0; k < ranges.length; k += 1) {
      if (ranges[k].start === offset) {
        atStart = ranges[k];
        break;
      }
    }
    if (atStart) {
      if (!levelByNode.has(atStart.child)) levelByNode.set(atStart.child, level);
      continue;
    }

    // 情况 B：断点落在纯文本节点内部 —— splitText 切断（纯文本不属于任何 rdx-* span）。
    let inside: ChildRange | null = null;
    for (let k = 0; k < ranges.length; k += 1) {
      if (offset > ranges[k].start && offset < ranges[k].end) {
        inside = ranges[k];
        break;
      }
    }
    if (inside && inside.child.nodeType === 3) {
      pendingSplits.push({ node: inside.child as Text, local: offset - inside.start, offset });
      continue;
    }

    // 情况 C：断点落在元素节点内部（F1 / F2 / F5 的 span 跨越断点）——
    // 严禁拆散 span：该元素整体留在上一行，断点顺延到下一个子节点起点。
    let next: ChildRange | null = null;
    for (let k = 0; k < ranges.length; k += 1) {
      if (ranges[k].start > offset) {
        next = ranges[k];
        break;
      }
    }
    if (next && !levelByNode.has(next.child)) levelByNode.set(next.child, level);
  }

  // 从后往前切断文本节点：先切靠后的 offset，靠前 offset 的相对偏移依然有效。
  pendingSplits.sort((a, b) => b.offset - a.offset);
  for (let i = 0; i < pendingSplits.length; i += 1) {
    const item = pendingSplits[i];
    if (item.local <= 0 || item.local >= item.node.data.length) continue;
    const tail = item.node.splitText(item.local);
    const level = levelByOffset.get(item.offset);
    if (level !== undefined && !levelByNode.has(tail)) levelByNode.set(tail, level);
  }

  if (levelByNode.size === 0) return false;

  const nodes = Array.from(block.childNodes);
  if (nodes.length === 0) return false;

  // 行 0：从块起始到第一个断点，层级取 lines[0].level（通常为 0）。
  let current = createLineElement(doc, lines[0].level);
  block.insertBefore(current, nodes[0]);

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const level = i === 0 ? undefined : levelByNode.get(node);
    if (level !== undefined) {
      current = createLineElement(doc, level);
      block.insertBefore(current, node);
    }
    current.appendChild(node);
  }
  return true;
}

/* ------------------------------ 对外入口 ------------------------------ */

/**
 * 应用 F3（规则引擎，同步）：先清除旧结构（幂等），再按当前配置切块。
 * 只处理段落级容器；排除区（code / table / LaTeX 等）内的文本由 collectTextRefs 跳过。
 */
export function applyChunk(root: HTMLElement, settings: ChunkSettings): void {
  if (!root) return;
  clearChunk(root);

  const blocks = collectBlocks(root);
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const { text } = collectTextRefs(block);
    if (!text || text.trim().length === 0) continue;

    const plan = planVstfLines(text, settings);
    if (plan.lines.length <= 1) continue;
    splitBlockIntoLines(block, plan.lines);
  }
}

/**
 * 应用 F3（可插拔引擎，异步）：用于本地服务引擎。
 * 每个块请求前记录文本快照，返回后校验节点仍在文档中且文本未变，否则丢弃（防悬空写入）。
 * 服务失败时该块自动降级为规则引擎，保证「引擎不可用 ≠ 功能消失」。
 */
export async function applyChunkAsync(
  root: HTMLElement,
  settings: ChunkSettings,
  provider: {
    sync(text: string, settings: ChunkSettings): Promise<VstfBreak[]>;
    prefetch?(texts: readonly string[], settings: ChunkSettings): Promise<number>;
  }
): Promise<void> {
  if (!root) return;
  clearChunk(root);

  const rule = new RuleBreakProvider();
  const blocks = collectBlocks(root);

  // 阶段 0：同步快照整篇块文本。onPostProcess 是同步的，异步 fetch 不可能在钩子内完成，
  // 因此这里先把「要规划什么」定下来（快照），再交给异步阶段，最后回填时用快照做一致性校验。
  const targets: HTMLElement[] = [];
  const snapshots: string[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const snapshot = collectTextRefs(block).text;
    if (!snapshot || snapshot.trim().length === 0) continue;
    targets.push(block);
    snapshots.push(snapshot);
  }
  if (targets.length === 0) return;

  // 阶段 1：整篇一次性预取（限并发），把 N 次串行 RTT 压成 1 批；失败只影响命中率，不影响正确性。
  if (typeof provider.prefetch === 'function') {
    try {
      await provider.prefetch(snapshots, settings);
    } catch {
      // 预取失败：逐块 sync 仍会各自请求或降级到规则引擎
    }
  }

  // 阶段 2：逐块落地。命中预取缓存时不发请求；服务失败的块单独降级到规则引擎（同批其它块不受影响）。
  for (let i = 0; i < targets.length; i += 1) {
    const block = targets[i];
    const snapshot = snapshots[i];

    let breaks: VstfBreak[];
    try {
      breaks = await provider.sync(snapshot, settings);
    } catch {
      breaks = rule.syncNow(snapshot, settings);
    }
    // 取消保护：请求返回时节点可能已脱离文档或被重写。
    if (!block.isConnected) return;
    if (collectTextRefs(block).text !== snapshot) continue;

    const lines = linesFromBreaks(snapshot, breaks);
    if (lines.length <= 1) continue;
    splitBlockIntoLines(block, lines);
  }
}

/** 移除阶梯行容器（unwrap 子节点）与历史 <br> 断行，并合并被拆开的文本节点，DOM 逐字节还原。 */
export function clearChunk(root: HTMLElement): void {
  if (!root) return;

  const dirtyParents: Node[] = [];

  // 1) 历史版本的行内 <br class="rdx-br" data-rdx="chunk">（升级后首次清理时需要）
  const brs = Array.from(root.querySelectorAll('br')).filter(
    (el) => el.getAttribute('data-rdx') === LEGACY_BR_MARK
  );
  for (let i = 0; i < brs.length; i += 1) {
    const br = brs[i];
    const parent = br.parentNode;
    if (!parent) continue;
    parent.removeChild(br);
    if (dirtyParents.indexOf(parent) < 0) dirtyParents.push(parent);
  }

  // 2) 阶梯行容器：unwrap（子节点整体上提）后删除容器；循环处理极端嵌套情况。
  let guard = 0;
  let lines = Array.from(root.querySelectorAll<HTMLElement>(`.${VSTF_LINE_CLASS}`));
  while (lines.length > 0 && guard < 5) {
    guard += 1;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const parent = line.parentNode;
      if (!parent) continue;
      while (line.firstChild) parent.insertBefore(line.firstChild, line);
      parent.removeChild(line);
      if (dirtyParents.indexOf(parent) < 0) dirtyParents.push(parent);
    }
    lines = Array.from(root.querySelectorAll<HTMLElement>(`.${VSTF_LINE_CLASS}`));
  }

  for (let i = 0; i < dirtyParents.length; i += 1) dirtyParents[i].normalize();
}

/** 判断元素是否阶梯行容器。 */
export function isVstfLine(el: Element | null): boolean {
  if (!el || el.nodeType !== 1) return false;
  return el.classList.contains(VSTF_LINE_CLASS);
}

/** 判断元素是否为历史版本的行内断行元素（向后兼容保留）。 */
export function isChunkBreak(el: Element | null): boolean {
  if (!el || el.nodeType !== 1) return false;
  return el.tagName === 'BR' && el.getAttribute('data-rdx') === LEGACY_BR_MARK;
}

/** 旧版 <br> class 名，供样式与调试引用。 */
export const CHUNK_LEGACY_BR_CLASS = LEGACY_BR_CLASS;
