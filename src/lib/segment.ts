// 文本切分工具：词切分（F5）、句切分（F1/F3）、Markdown 语法剥离 + offset 映射（C8）。
// 规格来源：技术报告 §2 C8、§5.5（分词与边界）。
// 纯函数实现，不读取全局状态、不依赖 obsidian 包。

export interface TextRange {
  from: number;
  to: number;
}

export interface WordRange extends TextRange {
  text: string;
}

export interface StripResult {
  /** 剥离语法字符后的纯文本。 */
  plain: string;
  /** map[plain 下标] = raw 下标；映射失败时为空数组，由调用方丢弃该块。 */
  map: number[];
}

/* ------------------------------ 词切分 ------------------------------ */

interface SegmentEntry {
  segment: string;
  index: number;
  isWordLike?: boolean;
}

interface SegmenterLike {
  segment(input: string): Iterable<SegmentEntry>;
}

type SegmenterCtor = new (
  locales?: string | string[],
  options?: { granularity?: 'word' | 'grapheme' | 'sentence' }
) => SegmenterLike;

/** 回退分词：字母 / 数字 / 撇号 / 连字符组成一个词。 */
const FALLBACK_WORD_RE = /[\p{L}\p{N}'’-]+/gu;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
/** 两个词段之间仅由连字符连接时合并为一个整词。 */
const HYPHEN_JOIN_RE = /^[-'’]+$/;

function createWordSegmenter(): SegmenterLike | null {
  const ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (!ctor) return null;
  try {
    return new ctor('en', { granularity: 'word' });
  } catch {
    return null;
  }
}

/**
 * 切分英文词。优先 Intl.Segmenter('en', {granularity:'word'})，
 * 不可用或结果为空时回退 /[\p{L}\p{N}'’-]+/u。
 * 标点、空白不会出现在结果中；连字符复合词保持整体（前缀拆分由 F5 渲染层处理）。
 */
export function splitWords(text: string): WordRange[] {
  const words: WordRange[] = [];
  if (!text) return words;

  const segmenter = createWordSegmenter();
  if (segmenter) {
    const iterator = segmenter.segment(text);
    for (const entry of iterator) {
      if (entry.isWordLike === false) continue;
      const piece = entry.segment;
      if (!WORD_CHAR_RE.test(piece)) continue;
      const last = words.length > 0 ? words[words.length - 1] : null;
      // Segmenter 会把 well-known 拆成两段；与回退正则保持一致的整词语义
      if (last && HYPHEN_JOIN_RE.test(text.slice(last.to, entry.index))) {
        last.to = entry.index + piece.length;
        last.text = text.slice(last.from, last.to);
        continue;
      }
      words.push({ from: entry.index, to: entry.index + piece.length, text: piece });
    }
    if (words.length > 0) return words;
  }

  FALLBACK_WORD_RE.lastIndex = 0;
  let match = FALLBACK_WORD_RE.exec(text);
  while (match) {
    words.push({ from: match.index, to: match.index + match[0].length, text: match[0] });
    match = FALLBACK_WORD_RE.exec(text);
  }
  return words;
}

/* ------------------------------ 句切分 ------------------------------ */

/** 常见缩写（小写、含点号形态），其后句点不触发断句。 */
const ABBREVIATIONS = new Set<string>([
  'mr', 'mrs', 'ms', 'mme', 'mlle', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc',
  'e.g', 'i.e', 'a.m', 'p.m', 'u.s', 'u.k', 'u.n', 'no', 'nos', 'fig', 'figs', 'inc',
  'ltd', 'co', 'corp', 'dept', 'univ', 'est', 'approx', 'al', 'ca', 'cf', 'vol', 'vols',
  'pp', 'ed', 'eds', 'gov', 'sen', 'rep', 'gen', 'col', 'capt', 'lt', 'sgt', 'rev',
  'hon', 'pres', 'ave', 'blvd', 'rd',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

const END_CHARS = new Set<string>(['!', '?', '。', '！', '？', '…']);
const CLOSER_CHARS = new Set<string>(['"', "'", '”', '’', ')', ']', '}', '»', '」', '』']);

/** 判断 dotIndex 处的句点是否属于缩写 / 小数，不应断句。 */
function isAbbreviationDot(text: string, dotIndex: number): boolean {
  const prev = dotIndex > 0 ? text[dotIndex - 1] : '';
  const next = dotIndex + 1 < text.length ? text[dotIndex + 1] : '';
  if (next && /[A-Za-z0-9]/.test(next)) return true; // 词内点：e.g / U.S / 3.14 / file.txt
  if (prev && next && /\d/.test(prev) && /\d/.test(next)) return true; // 3.14

  const match = /([A-Za-z](?:[A-Za-z.]*)?)$/.exec(text.slice(0, dotIndex));
  if (!match) return false;
  const token = match[1];
  if (ABBREVIATIONS.has(token.toLowerCase())) return true;
  if (/^[A-Z]$/.test(token)) return true; // 人名首字母：J. K. Rowling
  if (/^[A-Z]+(?:\.[A-Z]+)+$/.test(token)) return true; // U.S / U.K 形态
  return false;
}

function pushTrimmed(out: TextRange[], text: string, from: number, to: number): void {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  if (end > start) out.push({ from: start, to: end });
}

/**
 * 按 . ! ?（及中文句末标点、省略号）切分句子，返回去除首尾空白的区间。
 * 缩写（Mr./Dr./e.g./U.S. 等）、小数、单字母首字母、省略号不触发切分；
 * 空行视作硬边界；句末右引号 / 右括号归入前一句。
 */
export function splitSentences(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  if (!text) return ranges;

  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    let cut: number | null = null;

    if (END_CHARS.has(ch)) {
      cut = i + 1;
      while (cut < text.length && END_CHARS.has(text[cut])) cut += 1;
    } else if (ch === '.') {
      if (text[i + 1] === '.') continue; // 省略号只在最后一个点判定
      if (isAbbreviationDot(text, i)) continue;
      cut = i + 1;
    } else if (ch === '\n') {
      let probe = i + 1;
      while (probe < text.length && (text[probe] === ' ' || text[probe] === '\t' || text[probe] === '\r')) {
        probe += 1;
      }
      if (probe < text.length && text[probe] === '\n') cut = i; // 空行
    }

    if (cut === null) continue;

    let end = cut;
    while (end < text.length && CLOSER_CHARS.has(text[end])) end += 1;

    pushTrimmed(ranges, text, start, end);
    start = end;
    i = Math.max(end - 1, i);
  }

  pushTrimmed(ranges, text, start, text.length);
  return ranges;
}

/* --------------------------- Markdown 剥离 --------------------------- */

type PushFn = (ch: string, at: number) => void;

function findClosing(raw: string, from: number, open: string, close: string): number {
  let depth = 0;
  for (let i = from; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 链接 label 内部扫描：保留文字，丢弃强调标记。 */
function scanLabel(raw: string, from: number, to: number, push: PushFn): void {
  for (let i = from; i < to; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < to) {
      push(raw[i + 1], i + 1);
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '~' || ch === '=') continue;
    push(ch, i);
  }
}

/**
 * 剥离 Markdown 语法字符并建立 plain → raw 的下标映射（C8）。
 * 保留正文可读文字（链接 label、行内代码内容、HTML 标签外文字），
 * 丢弃 `** * _ ` # > [ ] ( )` 等标记、图片整体、HTML 标签、frontmatter。
 * 围栏代码块 / 未闭合行内代码 / 未闭合图片等无法可靠映射的情况返回空 map。
 */
export function stripMarkdown(raw: string): StripResult {
  if (!raw) return { plain: '', map: [] };

  const chars: string[] = [];
  const map: number[] = [];
  const push: PushFn = (ch, at) => {
    chars.push(ch);
    map.push(at);
  };
  const fail = (): StripResult => ({ plain: '', map: [] });

  let i = 0;

  // 前置 frontmatter 整块丢弃
  if (raw.startsWith('---\n') || raw.startsWith('---\r\n')) {
    const frontmatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(raw);
    if (!frontmatter) return fail();
    i = frontmatter[0].length;
  }

  let atLineStart = true;
  while (i < raw.length) {
    const ch = raw[i];

    // 围栏代码块：整块映射不可靠
    if (ch === '`' && raw.startsWith('```', i)) return fail();

    if (atLineStart) {
      if (ch === '\n' || ch === '\r') {
        push(ch, i);
        i += 1;
        continue;
      }
      const heading = /^#{1,6}[ \t]+/.exec(raw.slice(i));
      if (heading) {
        i += heading[0].length;
        atLineStart = false;
        continue;
      }
      const quote = /^>[ \t]?/.exec(raw.slice(i));
      if (quote) {
        i += quote[0].length;
        atLineStart = true;
        continue;
      }
      const rule = /^(?:-{3,}|\*{3,}|_{3,})[ \t]*(?:\r?\n|$)/.exec(raw.slice(i));
      if (rule) {
        i += rule[0].length;
        atLineStart = true;
        continue;
      }
      const task = /^[-*+][ \t]+\[[ xX]\][ \t]+/.exec(raw.slice(i));
      if (task) {
        i += task[0].length;
        atLineStart = false;
        continue;
      }
      const bullet = /^[-*+][ \t]+/.exec(raw.slice(i));
      if (bullet) {
        i += bullet[0].length;
        atLineStart = false;
        continue;
      }
      const ordered = /^\d{1,9}[.)][ \t]+/.exec(raw.slice(i));
      if (ordered) {
        i += ordered[0].length;
        atLineStart = false;
        continue;
      }
      atLineStart = false;
    }

    // 转义字符
    if (ch === '\\' && i + 1 < raw.length) {
      push(raw[i + 1], i + 1);
      i += 2;
      continue;
    }

    // 行内代码：保留内容，丢弃反引号
    if (ch === '`') {
      const runMatch = /^`+/.exec(raw.slice(i));
      const run = runMatch ? runMatch[0] : '`';
      const close = raw.indexOf(run, i + run.length);
      if (close < 0) return fail();
      for (let k = i + run.length; k < close; k += 1) push(raw[k], k);
      i = close + run.length;
      continue;
    }

    // 图片：整块丢弃（alt 与地址均不进入纯文本）
    if (ch === '!' && raw[i + 1] === '[') {
      const labelEnd = findClosing(raw, i + 1, '[', ']');
      if (labelEnd < 0) return fail();
      if (raw[labelEnd + 1] === '(') {
        const srcEnd = findClosing(raw, labelEnd + 1, '(', ')');
        if (srcEnd < 0) return fail();
        i = srcEnd + 1;
      } else {
        i = labelEnd + 1;
      }
      continue;
    }

    // 链接：[label](url) 保留 label；[[note|alias]] 保留 alias / note
    if (ch === '[') {
      if (raw[i + 1] === '[') {
        const end = raw.indexOf(']]', i + 2);
        if (end < 0) {
          push(ch, i);
          i += 1;
          continue;
        }
        const inner = raw.slice(i + 2, end);
        const bar = inner.lastIndexOf('|');
        const labelFrom = bar >= 0 ? i + 2 + bar + 1 : i + 2;
        for (let k = labelFrom; k < end; k += 1) push(raw[k], k);
        i = end + 2;
        continue;
      }

      const labelEnd = findClosing(raw, i, '[', ']');
      if (labelEnd >= 0 && raw[labelEnd + 1] === '(') {
        const destEnd = findClosing(raw, labelEnd + 1, '(', ')');
        if (destEnd >= 0) {
          scanLabel(raw, i + 1, labelEnd, push);
          i = destEnd + 1;
          continue;
        }
      }
      push(ch, i);
      i += 1;
      continue;
    }

    // HTML 标签
    if (ch === '<') {
      const tag = /^<\/?[A-Za-z][^<>]*>/.exec(raw.slice(i));
      if (tag) {
        i += tag[0].length;
        continue;
      }
      push(ch, i);
      i += 1;
      continue;
    }

    // 强调 / 高亮标记
    if (ch === '*') {
      i += 1;
      continue;
    }
    if (ch === '_') {
      const prev = i > 0 ? raw[i - 1] : '';
      const next = i + 1 < raw.length ? raw[i + 1] : '';
      if (/[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next)) {
        push(ch, i); // snake_case 词内下划线保留
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if ((ch === '~' || ch === '=') && raw[i + 1] === ch) {
      i += 2;
      continue;
    }

    if (ch === '\n') {
      push(ch, i);
      atLineStart = true;
      i += 1;
      continue;
    }

    push(ch, i);
    i += 1;
  }

  return { plain: chars.join(''), map };
}
