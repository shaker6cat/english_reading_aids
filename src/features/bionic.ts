// F5 仿生阅读（Bionic Reading）渲染层 —— Reading View 专用。
// 规格来源：技术报告 §5.5（前缀长度 / 分词 / 边界 / 渲染）、§2 C5–C9。
//
// 设计约束：
//   1. 只用标准 DOM API 与 src/lib 的纯函数，不依赖 obsidian 包，可在 Node + jsdom 下单测；
//   2. 每个词段切成「前缀 / 后缀」两个 span（`.rdx-bio-b` / `.rdx-bio-r`），
//      前缀额外带 `.rdx-bio`（与 styles.css 既有契约对齐，见其第 2 节）；
//   3. 只改 DOM 结构，不改字符：所有 offset 都相对原 Text 节点计算，禁止 innerHTML 重建；
//   4. 逆序包裹：同一 Text 节点内从文本末尾向前处理，先写高位 offset，保证低位 offset 仍有效；
//   5. 先收集全部文本节点再统一包裹，避免 TreeWalker 在结构变更后重复访问已拆分的文本节点。

import { forEachTextNode, wrapRange } from '../lib/dom';
import { splitWords } from '../lib/segment';
import type { BionicSettings } from '../lib/types';

/** 容器上的呈现通道属性，供 styles.css 的 `[data-rdx-bio-mode="color"]` 使用。 */
const ATTR_MODE = 'data-rdx-bio-mode';
/** 前缀 span（本模块主装饰）。 */
const CLS_PREFIX = 'rdx-bio-b';
/** 后缀 span。 */
const CLS_SUFFIX = 'rdx-bio-r';
/** 前缀的基础类名（与既有 styles.css 对齐）。 */
const CLS_PREFIX_BASE = 'rdx-bio';
/** color 模式下追加到前缀 span 的类名。 */
const CLS_COLOR = 'rdx-bio-c';
/** 前缀 span 的破折号邻接标记类（紧跟破折号之后的词，用于收紧视觉间隙）。 */
const CLS_DASH = 'rdx-bio-dash';

/** 破折号字符集：— U+2014、– U+2013、‒ U+2012、⸺ U+2E3A、⸻ U+2E3B。 */
const DASH_RE = /^[\u2014\u2013\u2012\u2E3A\u2E3B]$/;

/** §5.5 默认前缀占比 0.42；任务口径的兜底值为 1/3（向上取整）。 */
const DEFAULT_RATIO = 1 / 3;
/** 短词阈值兜底：字母/数字数 ≤ 3 的词整词加粗（§5.5），不截断。 */
const DEFAULT_MIN_WORD_LENGTH = 3;
/** 前缀长度上限兜底。 */
const DEFAULT_MAX_PREFIX = 5;

const LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u;
const HAS_LETTER_RE = /\p{L}/u;
/** 含汉字的词段：不走「短词整词加粗」分支，按词取前 k 字加粗（D2：中文按词拆字）。 */
const CJK_RE = /\p{Script=Han}/u;
/** 全大写缩写（NASA / U.S. / U.S）整词不按连字符拆分。 */
const ABBR_RE = /^(?:\p{Lu}{2,}|\p{Lu}(?:\.\p{Lu})+\.?)$/u;

/** 设置项之外允许出现的可选字段（阈值），缺失时按兜底值处理。 */
type BionicOptions = Partial<BionicSettings> & {
  minWordLength?: number;
  minLength?: number;
};

interface BionicConfig {
  /** 前缀占比，k = ceil(字母数 * ratio)。 */
  ratio: number;
  /** 前缀字母数上限。 */
  maxPrefix: number;
  /** 短词阈值，字母数 ≤ 该值时整词作为前缀 span（不截断）。 */
  minWordLength: number;
  /** 是否走 color 通道。 */
  color: boolean;
}

interface WrapItem {
  /** 相对 Text 节点的起点。 */
  from: number;
  /** 相对 Text 节点的终点（不含）。 */
  to: number;
  cls: string;
}

function resolveConfig(settings: BionicSettings): BionicConfig {
  const s = (settings ?? ({} as BionicSettings)) as BionicOptions;

  const ratio =
    typeof s.ratio === 'number' && Number.isFinite(s.ratio) && s.ratio > 0 && s.ratio < 1
      ? s.ratio
      : DEFAULT_RATIO;

  const maxPrefix =
    typeof s.maxPrefix === 'number' && Number.isFinite(s.maxPrefix) && s.maxPrefix >= 1
      ? Math.floor(s.maxPrefix)
      : DEFAULT_MAX_PREFIX;

  const rawMin =
    typeof s.minWordLength === 'number'
      ? s.minWordLength
      : typeof s.minLength === 'number'
        ? s.minLength
        : DEFAULT_MIN_WORD_LENGTH;
  const minWordLength =
    Number.isFinite(rawMin) && rawMin >= 0 ? Math.floor(rawMin) : DEFAULT_MIN_WORD_LENGTH;

  return { ratio, maxPrefix, minWordLength, color: s.mode === 'color' };
}

/** 统计字母与数字个数（标点、引号、连字符均不计入 §5.5 的 len）。 */
function countLetters(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (LETTER_OR_DIGIT_RE.test(ch)) count += 1;
  }
  return count;
}

/**
 * 前缀字母数。
 * - letters ≤ minWordLength：整词分支，直接返回 letters（整词全部作为前缀 span），
 *   该分支必须先于 maxPrefix 封顶判断，保证短词不被 maxPrefix 截断；
 * - letters > minWordLength：k = ceil(len * ratio)，并受 maxPrefix 封顶（至少 1）。
 * - cjk 为真（含汉字词段）：只加粗词首 1 字，与 ratio 无关。
 *   汉字单字视觉密度远大于拉丁字母，若按 ratio 取前缀，3 字词会粗到 2 字（如「一段落」→「一段」），
 *   整段观感偏重；同时日文/中文里 1–3 字词占绝对多数，走比例分支会让加粗密度接近 100%
 *  （这正是 D2 修复前「整段全粗」的成因），故对 CJK 一律封顶 k = 1。
 */
function prefixLength(letters: number, cfg: BionicConfig, cjk = false): number {
  if (letters <= 0) return 0;
  if (cjk) return 1;
  if (letters <= cfg.minWordLength) return letters;
  const cap = Math.min(letters, cfg.maxPrefix);
  const k = Math.ceil(letters * cfg.ratio);
  return Math.max(1, Math.min(cap, k));
}

/** 返回 text 中第 n 个「字母/数字」之后的下标，用于把字母数换算成字符宽度。 */
function indexAfterLetters(text: string, n: number): number {
  if (n <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (LETTER_OR_DIGIT_RE.test(text.charAt(i))) {
      seen += 1;
      if (seen === n) return i + 1;
    }
  }
  return text.length;
}

/**
 * 计算一个词的前缀/后缀包裹清单（相对 Text 节点坐标）。
 * 连字符复合词按 `-` 分段，各段分别取前缀；全大写缩写整词不拆。
 */
function collectWordItems(
  wordText: string,
  wordFrom: number,
  cfg: BionicConfig,
  prefixCls: string
): WrapItem[] {
  const items: WrapItem[] = [];

  const pushSegment = (start: number, end: number): void => {
    const seg = wordText.slice(start, end);
    const letters = countLetters(seg);
    if (letters === 0) return;
    const k = prefixLength(letters, cfg, CJK_RE.test(seg));
    const width = indexAfterLetters(seg, k);
    if (width <= 0) return;
    const absFrom = wordFrom + start;
    const absTo = wordFrom + start + width;
    items.push({ from: absFrom, to: absTo, cls: prefixCls });

    // 后缀区间：前缀之后到本段结束；纯标点残渣不再包裹，避免无意义装饰
    const rest = seg.slice(width);
    if (rest && LETTER_OR_DIGIT_RE.test(rest)) {
      items.push({ from: absTo, to: wordFrom + end, cls: CLS_SUFFIX });
    }
  };

  if (ABBR_RE.test(wordText)) {
    pushSegment(0, wordText.length);
    return items;
  }

  let segStart = 0;
  for (let i = 0; i <= wordText.length; i += 1) {
    if (i === wordText.length || wordText.charAt(i) === '-') {
      pushSegment(segStart, i);
      segStart = i + 1;
    }
  }

  return items;
}

/** 词前一个字符是否为破折号（按原 Text 节点的 data 与绝对下标判定，不受包裹偏移影响）。 */
function isDashBefore(data: string, from: number): boolean {
  if (from <= 0 || from > data.length) return false;
  return DASH_RE.test(data.charAt(from - 1));
}

/** 包裹单个 Text 节点；从后向前处理，保证已包裹的高位 offset 不影响低位计算。 */
function wrapTextNode(node: Text, cfg: BionicConfig): void {
  const data = node.data;
  if (!data || data.trim() === '') return;

  const prefixCls = cfg.color ? `${CLS_PREFIX} ${CLS_PREFIX_BASE} ${CLS_COLOR}` : `${CLS_PREFIX} ${CLS_PREFIX_BASE}`;
  const dashPrefixCls = `${prefixCls} ${CLS_DASH}`;
  const items: WrapItem[] = [];

  for (const word of splitWords(data)) {
    const letters = countLetters(word.text);
    // 无字母数字（纯标点 / 空白）跳过；纯数字等无字母词也不装饰
    if (letters === 0) continue;
    if (!HAS_LETTER_RE.test(word.text)) continue;
    const cls = isDashBefore(data, word.from) ? dashPrefixCls : prefixCls;
    const wordItems = collectWordItems(word.text, word.from, cfg, cls);
    for (const item of wordItems) items.push(item);
  }

  if (items.length === 0) return;

  items.sort((a, b) => (b.from - a.from) || (b.to - a.to));
  for (const item of items) {
    wrapRange(node, item.from, item.to, item.cls);
  }
}

/** 判断元素是否是本模块产生的包裹 span。 */
function isBionicSpan(el: Element): boolean {
  const list = el.classList;
  if (!list) return false;
  return list.contains(CLS_PREFIX) || list.contains(CLS_SUFFIX) || list.contains(CLS_PREFIX_BASE);
}

/**
 * 应用 F5：遍历 root 内文本节点，为每个词段加前缀/后缀 span。
 * 幂等：调用前先清理上一次的包裹，避免重复嵌套。
 */
export function applyBionic(root: HTMLElement, settings: BionicSettings): void {
  if (!root) return;

  const cfg = resolveConfig(settings);
  clearBionic(root);

  if (typeof root.setAttribute === 'function') {
    root.setAttribute(ATTR_MODE, cfg.color ? 'color' : 'weight');
  }

  // 先收集，再包裹：TreeWalker 走完后结构变更不会导致重复访问
  const nodes: Text[] = [];
  forEachTextNode(root, (n) => {
    const parent = n.parentElement;
    if (parent && isBionicSpan(parent)) return;
    nodes.push(n);
  });

  for (const node of nodes) wrapTextNode(node, cfg);
}

/**
 * 还原 F5：移除本模块产生的全部包裹 span 并合并文本节点，DOM 恢复到包裹前状态。
 * 只清理 rdx-bio* 装饰，不影响其他模块的包裹（adapter 级还原仍可用 lib 的 clearWraps）。
 */
export function clearBionic(root: HTMLElement): void {
  if (!root) return;

  const dirty: Node[] = [];
  const spans = Array.from(root.querySelectorAll('span'));
  for (const span of spans) {
    if (!isBionicSpan(span)) continue;
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    if (dirty.indexOf(parent) < 0) dirty.push(parent);
  }

  for (const parent of dirty) parent.normalize();

  if (typeof root.hasAttribute === 'function' && root.hasAttribute(ATTR_MODE)) {
    root.removeAttribute(ATTR_MODE);
  }
}
