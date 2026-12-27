// F2 Beeline 渐进色彩 —— 纯函数实现
// 规格来源：技术报告 §4（STAGE 1.5 color）、§5.2（F2 Beeline）、§2 C9（可还原）、§6.1 / §6.2（color 通道独占）。
// 块内按阅读顺序为每个词分配颜色：色相从 hueStart 线性插值到 hueEnd，形成「从暖到冷」的阅读进度引导。
// 颜色只写入逐词 span 的 inline style，绝不改写任何字符；clearBeeline 摘除 span 后 normalize，DOM 逐字节还原。
// 无跨块全局状态：每块的色相序列只由该块自身的词序与配置决定，滚动 / 缩放 / 主题切换后恒定可复现。

import type { TextNodeRef } from '../lib/dom';
import { collectTextRefs, isExcluded, locateTextOffset, wrapRange } from '../lib/dom';
import { splitSentences, splitWords } from '../lib/segment';
import type { BeelineSettings } from '../lib/types';

/** 逐词包裹的 span class。清除时以它为唯一定位依据，避免误伤 F5 的 span。 */
export const BEELINE_CLASS = 'rdx-bl';
const WORD_CLASS = BEELINE_CLASS;
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, figcaption, dd, dt';

/* ------------------------------ 颜色插值（可在 Node 下单独单测） ------------------------------ */

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * 色相线性插值。t 越界自动夹到 [0, 1]；结果不做 360° 取模，
 * 保证沿阅读顺序的数值严格单调（跨 0/360 时由 CSS 自行环绕取色）。
 */
export function interpolateHue(hueStart: number, hueEnd: number, t: number): number {
  const start = Number.isFinite(hueStart) ? hueStart : 0;
  const end = Number.isFinite(hueEnd) ? hueEnd : start;
  const ratio = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const hue = start + (end - start) * ratio;
  return Math.round(hue * 100) / 100;
}

/** 组装 inline style 使用的 hsl() 颜色串；饱和度与亮度按百分比夹到 [0, 100]。 */
export function beelineColor(hue: number, saturation: number, lightness: number): string {
  const h = Number.isFinite(hue) ? hue : 0;
  const s = Math.round(clampNumber(saturation, 0, 100, 65));
  const l = Math.round(clampNumber(lightness, 0, 100, 45));
  return `hsl(${h}, ${s}%, ${l}%)`;
}

/**
 * 块内逐词的进度序列（0 → 1）。
 * resetPerSentence 为 false 时整块线性推进；为 true 时每个句子重新从 0 推进到 1。
 * sentenceOfWord 需按阅读顺序给出每个词所属的句号。
 */
export function planBeelineProgress(sentenceOfWord: number[], resetPerSentence: boolean): number[] {
  const total = sentenceOfWord.length;
  const progress: number[] = new Array(total);
  if (total === 0) return progress;

  if (!resetPerSentence) {
    for (let i = 0; i < total; i += 1) progress[i] = total === 1 ? 0 : i / (total - 1);
    return progress;
  }

  let groupStart = 0;
  for (let i = 1; i <= total; i += 1) {
    if (i < total && sentenceOfWord[i] === sentenceOfWord[groupStart]) continue;
    const length = i - groupStart;
    for (let j = groupStart; j < i; j += 1) {
      progress[j] = length <= 1 ? 0 : (j - groupStart) / (length - 1);
    }
    groupStart = i;
  }
  return progress;
}

/** 纯函数：给定逐词句号，返回逐词颜色串（与 sentenceOfWord 等长）。不依赖 DOM 与 obsidian。 */
export function planBeelineColors(sentenceOfWord: number[], settings: BeelineSettings): string[] {
  const progress = planBeelineProgress(sentenceOfWord, settings.resetPerSentence === true);
  const colors: string[] = new Array(progress.length);
  for (let i = 0; i < progress.length; i += 1) {
    const hue = interpolateHue(settings.hueStart, settings.hueEnd, progress[i]);
    colors[i] = beelineColor(hue, settings.saturation, settings.lightness);
  }
  return colors;
}

/* ------------------------------ DOM 落地 ------------------------------ */

interface BeelineSlot {
  node: Text;
  from: number;
  to: number;
}

interface BlockPlan {
  slots: BeelineSlot[];
  sentences: number[];
}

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

/** 收集一个块内的逐词位置与句号；跨文本节点的词整词跳过，绝不拆包。 */
function collectBlockPlan(block: Element): BlockPlan | null {
  const refs: TextNodeRef[] = [];
  const collected = collectTextRefs(block);
  const text = collected.text;
  if (!text) return null;
  for (let i = 0; i < collected.refs.length; i += 1) refs.push(collected.refs[i]);

  const words = splitWords(text);
  if (words.length === 0) return null;
  const sentences = splitSentences(text);

  const slots: BeelineSlot[] = [];
  const sentenceIds: number[] = [];
  let cursor = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    while (cursor < sentences.length && sentences[cursor].to <= word.from) cursor += 1;
    const sentenceId = sentences.length === 0 ? 0 : Math.min(cursor, sentences.length - 1);

    const head = locateTextOffset(refs, word.from);
    const tail = locateTextOffset(refs, word.to - 1);
    if (!head || !tail) continue;
    if (head.ref.node !== tail.ref.node) continue;

    slots.push({ node: head.ref.node, from: head.offset, to: tail.offset + 1 });
    sentenceIds.push(sentenceId);
  }
  if (slots.length === 0) return null;
  return { slots, sentences: sentenceIds };
}

function applyBlock(block: Element, settings: BeelineSettings): number {
  if (isExcluded(block)) return 0;
  const plan = collectBlockPlan(block);
  if (!plan) return 0;

  const colors = planBeelineColors(plan.sentences, settings);

  // 按文本节点分组；节点内从后往前包裹，避免前一次 splitText 打乱后续 offset。
  const byNode = new Map<Text, { from: number; to: number; color: string }[]>();
  for (let i = 0; i < plan.slots.length; i += 1) {
    const slot = plan.slots[i];
    const item = { from: slot.from, to: slot.to, color: colors[i] };
    const list = byNode.get(slot.node);
    if (list) list.push(item);
    else byNode.set(slot.node, [item]);
  }

  let painted = 0;
  byNode.forEach((items, node) => {
    items.sort((a, b) => b.from - a.from);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const span = wrapRange(node, item.from, item.to, WORD_CLASS);
      if (!span) continue;
      span.setAttribute('style', `color:${item.color}`);
      painted += 1;
    }
  });
  return painted;
}

/**
 * 应用 F2：先摘除旧 span（幂等），再按块着色。
 * 返回实际着色的词数（便于自测与统计）。
 */
export function applyBeeline(root: Element, settings: BeelineSettings): number {
  if (!root || !settings) return 0;
  clearBeeline(root);
  const blocks = resolveBlocks(root);
  let painted = 0;
  for (let i = 0; i < blocks.length; i += 1) painted += applyBlock(blocks[i], settings);
  return painted;
}

/**
 * 清除 F2：仅摘除 `.rdx-bl` 包裹 span 并合并相邻文本节点（不动 F5 的 span）。
 * 摘除后 inline style 随 span 一起消失，DOM 逐字节还原。
 */
export function clearBeeline(root: Element): void {
  if (!root) return;
  const parents = new Set<Node>();

  if (root.nodeType === 1 && root.classList.contains(WORD_CLASS)) {
    const outer = root.parentNode;
    if (outer) {
      while (root.firstChild) outer.insertBefore(root.firstChild, root);
      outer.removeChild(root);
      parents.add(outer);
    }
  }

  const spans = Array.from(root.querySelectorAll('span.' + WORD_CLASS));
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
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

/** 是否为 F2 的逐词 span。 */
export function isBeelineSpan(el: Element): boolean {
  if (!el || el.nodeType !== 1) return false;
  return el.nodeType === 1 && el.classList.contains(WORD_CLASS);
}
