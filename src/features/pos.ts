// F1 词性高亮 —— 纯函数实现
// 规格来源：技术报告 §4（STAGE 4 color，F1 位序任意）、§5.1（F1 词性高亮）、§2 C9（可还原）。
// 口径：只为实词（名词 / 动词 / 形容词 / 副词）着色；冠词 / 介词 / 连词 / 代词 / 助动词一律不包裹。
// 颜色由 CSS 变量驱动（styles.css 中 [data-rdx="on"] .rdx-pos-*），本文件绝不写 inline color ——
// 与 F2 的 inline style 方案刻意区分，保证 F1 与 F2 / 主题切换互不干扰。
// 还原：clearPos 只摘除带 rdx-pos-* 的 span 并 normalize，摘除后 DOM 逐字节回到包裹前。
// 渲染层不依赖 obsidian，也不 import 分析器实现（只依赖 Analyzer 接口），可整体在 Node + jsdom 下单测。

import type { PosSpan } from '../lib/pos-analyzer';
import type { Pos, PosSettings } from '../lib/types';
import type { TextNodeRef } from '../lib/dom';
import { collectTextRefs, isExcluded, locateTextOffset, wrapRange } from '../lib/dom';
import { splitWords } from '../lib/segment';

/** 四类实词的 class（styles.css 中已存在对应规则，颜色走 --rdx-pos-* 变量）。 */
export const POS_NOUN_CLASS = 'rdx-pos-noun';
export const POS_VERB_CLASS = 'rdx-pos-verb';
export const POS_ADJ_CLASS = 'rdx-pos-adj';
export const POS_ADV_CLASS = 'rdx-pos-adv';
/** 功能词 class（仅当用户显式开启「标注功能词」时使用；默认不产出）。 */
export const POS_FUNC_CLASS = 'rdx-pos-func';

/** 清除 F1 时的定位依据：任何以 rdx-pos- 开头的 class 都算 F1 的 span。 */
export const POS_CLASS_PREFIX = 'rdx-pos-';

/** 块级选择器与 F2 / F3 / F4 保持一致，避免同一段落被不同效果切到不同粒度。 */
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, figcaption, dd, dt';

/** §5.1：段长超过该词数则整段跳过，避免超长块拖慢阅读视图。 */
export const POS_MAX_BLOCK_WORDS = 800;

/** 实词 pos → class。 */
const CONTENT_CLASS: Partial<Record<Pos, string>> = {
  noun: POS_NOUN_CLASS,
  verb: POS_VERB_CLASS,
  adj: POS_ADJ_CLASS,
  adv: POS_ADV_CLASS,
};

/** 功能词 pos → 是否属于功能词组。 */
const FUNCTION_POS: Pos[] = ['prep', 'conj', 'pron', 'det'];

export interface PosSlot {
  node: Text;
  /** 相对该文本节点的偏移（半开区间）。 */
  from: number;
  to: number;
  cls: string;
}

/* ------------------------------ 纯函数：类别裁决 ------------------------------ */

function classEnabled(pos: Pos, settings: PosSettings): boolean {
  const classes = settings.classes;
  if (!classes) return true;
  switch (pos) {
    case 'noun':
      return classes.noun !== false;
    case 'verb':
      return classes.verb !== false;
    case 'adj':
      return classes.adj !== false;
    case 'adv':
      return classes.adv !== false;
    default:
      return true;
  }
}

function functionWordsEnabled(settings: PosSettings): boolean {
  return settings.markFunctionWords === true || settings.scope === 'all';
}

/**
 * 纯函数：给定词性，返回应使用的 class；返回 null 表示该词不包裹（功能词默认在此被拦下）。
 * 不依赖 DOM，可单独单测。
 */
export function posClassName(pos: Pos, settings: PosSettings): string | null {
  if (pos === 'other') return null;
  if (FUNCTION_POS.indexOf(pos) >= 0) return functionWordsEnabled(settings) ? POS_FUNC_CLASS : null;
  const cls = CONTENT_CLASS[pos];
  if (!cls) return null;
  return classEnabled(pos, settings) ? cls : null;
}

/* ------------------------------ 纯函数：位置规划 ------------------------------ */

/**
 * 纯函数：把分析器输出的 offset 区间映射到文本节点上的可包裹区间。
 * 跨文本节点的词整词跳过（绝不把一个词拆成两个 span）；映射失败的区间丢弃。
 */
export function planPosSlots(spans: PosSpan[], refs: TextNodeRef[], settings: PosSettings): PosSlot[] {
  const slots: PosSlot[] = [];
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    const cls = posClassName(span.pos, settings);
    if (!cls) continue;
    if (span.to <= span.from) continue;

    const head = locateTextOffset(refs, span.from);
    const tail = locateTextOffset(refs, span.to - 1);
    if (!head || !tail) continue;
    if (head.ref.node !== tail.ref.node) continue;

    slots.push({ node: head.ref.node, from: head.offset, to: tail.offset + 1, cls });
  }
  return slots;
}

/** 块内纯文本 + 词数判断：超长块（>800 词）整段跳过。 */
export function shouldAnalyzeBlock(text: string): boolean {
  if (text.trim() === '') return false;
  return splitWords(text).length <= POS_MAX_BLOCK_WORDS;
}

/* ------------------------------ DOM 落地 ------------------------------ */

/** 枚举块级元素：root 自身是块则只处理自身，否则处理其后代块（嵌套块由最外层块统一处理）。 */
function resolveBlocks(root: Element): Element[] {
  if (!root) return [];
  if (typeof root.matches === 'function' && root.matches(BLOCK_SELECTOR)) return [root];

  const found = Array.from(root.querySelectorAll(BLOCK_SELECTOR));
  const blocks: Element[] = [];
  for (let i = 0; i < found.length; i += 1) {
    const block = found[i];
    const parent = block.parentElement;
    const nearest = parent ? parent.closest(BLOCK_SELECTOR) : null;
    if (nearest && nearest !== root && root.contains(nearest)) continue;
    blocks.push(block);
  }
  return blocks;
}

/** 块内是否已有 F1 的 span（用于统计与自检）。 */
export function countPosSpans(block: Element): number {
  if (!block || typeof block.querySelectorAll !== 'function') return 0;
  return block.querySelectorAll('[class^="rdx-pos-"], [class*=" rdx-pos-"]').length;
}

function applyBlock(block: Element, analyzerAnalyze: (text: string) => PosSpan[], settings: PosSettings): number {
  if (isExcluded(block)) return 0;
  const collected = collectTextRefs(block);
  const text = collected.text;
  if (!shouldAnalyzeBlock(text)) return 0;

  const spans = analyzerAnalyze(text);
  if (spans.length === 0) return 0;

  const refs: TextNodeRef[] = collected.refs;
  const slots = planPosSlots(spans, refs, settings);
  if (slots.length === 0) return 0;

  // 按文本节点分组；节点内从后往前包裹，避免前一次 splitText 打乱后续 offset。
  const byNode = new Map<Text, PosSlot[]>();
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    const list = byNode.get(slot.node);
    if (list) list.push(slot);
    else byNode.set(slot.node, [slot]);
  }

  let painted = 0;
  byNode.forEach((items, node) => {
    items.sort((a, b) => b.from - a.from);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const span = wrapRange(node, item.from, item.to, item.cls);
      if (span) painted += 1;
    }
  });
  return painted;
}

/**
 * 应用 F1：先摘除旧 span（保证幂等），再按块标注词性。
 * analyzer 只被当作 `(text) => PosSpan[]` 使用，缓存实现（CachedAnalyzer）对调用方透明。
 * 返回实际包裹的词数（便于自测与统计）；未启用 / 关闭着色时返回 0 且不产生任何 DOM 写入。
 */
export function applyPos(root: Element, analyzer: { analyze(text: string): PosSpan[] } | null, settings: PosSettings): number {
  if (!root || !analyzer || !settings) return 0;
  if (settings.colorize === false) {
    clearPos(root);
    return 0;
  }

  clearPos(root);
  const blocks = resolveBlocks(root);
  let painted = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    painted += applyBlock(blocks[i], (text: string) => analyzer.analyze(text), settings);
  }
  return painted;
}

/**
 * 清除 F1：只摘除带 rdx-pos-* class 的 span，子节点（可能含 F5 的 span）原样上提，
 * 随后 normalize 合并相邻文本节点 —— 摘除后 innerHTML 与包裹前逐字节一致。
 */
export function clearPos(root: Element): void {
  if (!root) return;
  const parents = new Set<Node>();

  if (root.nodeType === 1 && hasPosClass(root)) {
    const outer = root.parentNode;
    if (outer) {
      while (root.firstChild) outer.insertBefore(root.firstChild, root);
      outer.removeChild(root);
      parents.add(outer);
    }
  }

  const spans = Array.from(root.querySelectorAll('span'));
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!hasPosClass(span)) continue;
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    parents.add(parent);
  }

  parents.forEach((parent) => {
    if (typeof parent.normalize === 'function') parent.normalize();
  });
}

/** 是否为 F1 的词性 span。 */
export function hasPosClass(el: Element): boolean {
  if (!el || el.nodeType !== 1) return false;
  const list = el.classList;
  if (!list) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].startsWith(POS_CLASS_PREFIX)) return true;
  }
  return false;
}

/** 自检用：统计 root 内各类词性 span 的数量。 */
export function countPosByClass(root: Element): Record<string, number> {
  const result: Record<string, number> = {
    [POS_NOUN_CLASS]: 0,
    [POS_VERB_CLASS]: 0,
    [POS_ADJ_CLASS]: 0,
    [POS_ADV_CLASS]: 0,
    [POS_FUNC_CLASS]: 0,
  };
  if (!root || typeof root.querySelectorAll !== 'function') return result;
  const spans = Array.from(root.querySelectorAll('span'));
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    for (let j = 0; j < span.classList.length; j += 1) {
      const name = span.classList[j];
      if (name in result) result[name] += 1;
    }
  }
  return result;
}

export type { PosSpan };
