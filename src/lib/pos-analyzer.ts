// F1 词性分析器 —— Analyzer 抽象 + compromise 懒加载实现 + 块级结果缓存。
// 规格来源：技术报告 §3（分析层）、§5.1（F1 词性高亮口径）、§4 STAGE 1（analyze）。
// 约束：C1 引擎只用 compromise，禁止 transformers.js / ONNX / 远程服务；接口不得泄漏 compromise 的类型。
// 纯逻辑实现：不触碰 DOM、不依赖 obsidian 包，可在 Node + jsdom 下单测。
//
// ── 引擎入口说明（重要，影响体积）─────────────────────────────────────────
// `compromise/one` 只组装 tokenizer / match / tag API（见 node_modules/compromise/src/one.js），
// **不含 preTagger / postTagger**：实测 `nlp('The brilliant students').json({terms:{tags:true}})`
// 返回的每个 term 的 tags 都是空数组，无法产出任何词性，F1 无法落地。
// 词性标注能力从 `compromise/two` 起才具备（src/two.js 才 plugin(preTag) / plugin(postTagger)），
// 所以本实现固定使用 `compromise/two`（仍不引入全量入口 `compromise` 与 `compromise/three`）。
// 实测体积（esbuild --bundle --minify --format=esm --platform=browser）：
//   one 101102 B / gzip 39279 B；two 276989 B / gzip 129134 B。
// 引擎只在这里被 import 一次，替换引擎只需改本文件的 import 与 resolveNlp。

import { splitSentences } from './segment';
import type { Pos } from './types';

/** 词性片段：块内纯文本上的 offset 区间 + 词性。 */
export interface PosSpan {
  from: number;
  to: number;
  pos: Pos;
}

/**
 * 分析器抽象。渲染层只依赖这个接口，日后换成别的引擎不需要改动 src/features/pos.ts。
 * 注意：接口只出现 from/to/pos，compromise 的 term / doc 类型一律不出本文件。
 */
export interface Analyzer {
  readonly id: string;
  /** 对一段纯文本做词性标注；返回的 offset 相对该文本自身（0-based，半开区间）。 */
  analyze(text: string): PosSpan[];
}

/** 缓存统计，供自检与测试断言读取。 */
export interface AnalyzerCacheStats {
  hits: number;
  misses: number;
  size: number;
}

const ENGINE_ID = 'compromise/two';

/* ---------------------------- compromise 类型收敛 ---------------------------- */

interface RawTerm {
  text?: unknown;
  pre?: unknown;
  post?: unknown;
  tags?: unknown;
}

type NlpFactory = (text: string) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return isRecord(value) && typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';
}

/** compromise 的 tags 可能是数组，也可能是 Set；统一成去掉前导 # 的字符串数组。 */
function normalizeTags(raw: unknown): string[] {
  const out: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value !== 'string' || value.length === 0) return;
    out.push(value.charAt(0) === '#' ? value.slice(1) : value);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) push(item);
    return out;
  }
  if (isIterable(raw)) {
    for (const item of raw) push(item);
  }
  return out;
}

/** 把 json() / terms().json() 的任意形态摊平成 term 列表（保持文档顺序）。 */
function collectTerms(node: unknown, out: RawTerm[], depth = 0): void {
  if (depth > 6 || node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const child of node) collectTerms(child, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  if (Array.isArray(node.terms)) {
    collectTerms(node.terms, out, depth + 1);
    return;
  }
  if (typeof node.text === 'string') out.push(node as RawTerm);
}

const WORD_EDGE_RE = /^[^A-Za-z0-9'’-]+|[^A-Za-z0-9'’-]+$/g;

/** 去掉 term 两端附着的标点（compromise 偶尔把标点并进 term.text）。 */
function trimWord(word: string): { core: string; lead: number } {
  const core = word.replace(WORD_EDGE_RE, '');
  if (core === '') return { core: '', lead: 0 };
  return { core, lead: word.indexOf(core) };
}

interface TermRecord {
  from: number;
  to: number;
  word: string;
  tags: string[];
}

/**
 * 把 term 序列映射回纯文本 offset。
 * term 自带 pre / post 空白串，正常情况下 cursor 推进即可对齐；
 * 对齐失败时退化为 indexOf，仍失败则丢弃该 term（宁可少着色，不可错位着色）。
 */
function buildTermRecords(text: string, terms: RawTerm[]): TermRecord[] {
  const out: TermRecord[] = [];
  let cursor = 0;
  for (const term of terms) {
    const raw = typeof term.text === 'string' ? term.text : '';
    if (raw === '') continue;
    const pre = typeof term.pre === 'string' ? term.pre : '';
    const post = typeof term.post === 'string' ? term.post : '';
    const trimmed = trimWord(raw);
    if (trimmed.core === '') continue;

    let from = cursor + pre.length + trimmed.lead;
    if (text.slice(from, from + trimmed.core.length) !== trimmed.core) {
      const idx = text.indexOf(trimmed.core, cursor);
      if (idx < 0) continue;
      from = idx;
    }
    const to = from + trimmed.core.length;
    const postAligned = post.length === 0 || text.slice(to, to + post.length) === post;
    cursor = postAligned ? to + post.length : to;
    out.push({ from, to, word: trimmed.core, tags: normalizeTags(term.tags) });
  }
  return out;
}

/* ------------------------------- 词性判定 ------------------------------- */

function hasTag(tags: string[], tag: string): boolean {
  for (let i = 0; i < tags.length; i += 1) if (tags[i].toLowerCase() === tag.toLowerCase()) return true;
  return false;
}

function hasAnyTag(tags: string[], wanted: string[]): boolean {
  for (let i = 0; i < wanted.length; i += 1) if (hasTag(tags, wanted[i])) return true;
  return false;
}

/** 助动词 / 系动词 / 情态动词：§5.1 明确要求功能词不着色，故一律归 other。 */
const AUX_TAGS = ['Auxiliary', 'Copula', 'Modal', 'Negative'];

/**
 * compromise tags → 本项目的 Pos。
 * 判定顺序刻意把功能词放在名词之前：compromise 会把 they / it 同时标成 Noun + Pronoun，
 * 若先判 Noun 就会把代词当成名词着色。
 */
export function classifyTags(tags: string[]): Pos {
  if (hasAnyTag(tags, AUX_TAGS)) return 'other';
  if (hasTag(tags, 'Pronoun')) return 'pron';
  if (hasTag(tags, 'Determiner')) return 'det';
  if (hasTag(tags, 'Preposition')) return 'prep';
  if (hasTag(tags, 'Conjunction')) return 'conj';
  if (hasTag(tags, 'Adverb')) return 'adv';
  if (hasTag(tags, 'Adjective')) return 'adj';
  if (hasTag(tags, 'Verb')) return 'verb';
  if (hasTag(tags, 'Noun')) return 'noun';
  return 'other';
}

const CAPITALIZED_RE = /^[A-Z][a-z'’-]*$/;

function collectSentenceStarts(text: string): number[] {
  const starts: number[] = [];
  const sentences = splitSentences(text);
  for (let i = 0; i < sentences.length; i += 1) starts.push(sentences[i].from);
  if (starts.length === 0) starts.push(0);
  return starts;
}

/** term 是否位于句首（允许句首引号等非字母前缀）。 */
function isSentenceHead(term: TermRecord, sentenceStarts: number[], text: string): boolean {
  for (let i = 0; i < sentenceStarts.length; i += 1) {
    const start = sentenceStarts[i];
    if (start > term.from) continue;
    const gap = text.slice(start, term.from);
    if (!/[A-Za-z0-9]/.test(gap)) return true;
  }
  return false;
}

/**
 * §5.1「句首降权」：句首大写词的词性证据最弱 ——
 * 例如 "Reading improves vocabulary." 里 Reading 会被标成 Noun，实际可能是动名词。
 * 规则：句首 + 首字母大写 + 判为 noun + 只带 Singular/Noun 这类弱名词证据（无 Plural / Actor / Possessive）
 * 时不生成 span（降级为 other），避免误导性着色。
 */
function downgradeSentenceHead(term: TermRecord, pos: Pos, sentenceStarts: number[], text: string): Pos {
  if (pos !== 'noun') return pos;
  if (!CAPITALIZED_RE.test(term.word)) return pos;
  if (!isSentenceHead(term, sentenceStarts, text)) return pos;
  if (hasAnyTag(term.tags, ['Plural', 'Actor', 'Possessive'])) return pos;
  return 'other';
}

/* ----------------------------- compromise 实现 ----------------------------- */

class CompromiseAnalyzer implements Analyzer {
  readonly id = ENGINE_ID;

  private readonly nlp: NlpFactory;

  constructor(nlp: NlpFactory) {
    this.nlp = nlp;
  }

  analyze(text: string): PosSpan[] {
    if (text.trim() === '') return [];
    let payload: unknown;
    try {
      const doc = this.nlp(text);
      payload = isRecord(doc) && typeof doc.json === 'function' ? (doc.json as (opts?: unknown) => unknown)({ terms: { tags: true } }) : null;
    } catch (error) {
      console.warn('[english-reading] F1 词性分析失败，已跳过该块', error);
      return [];
    }

    const terms: RawTerm[] = [];
    collectTerms(payload, terms);
    const records = buildTermRecords(text, terms);
    if (records.length === 0) return [];

    const sentenceStarts = collectSentenceStarts(text);
    const spans: PosSpan[] = [];
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      const pos = downgradeSentenceHead(record, classifyTags(record.tags), sentenceStarts, text);
      spans.push({ from: record.from, to: record.to, pos });
    }
    return spans;
  }
}

function resolveNlp(mod: unknown): NlpFactory {
  const candidate = isRecord(mod) && 'default' in mod ? (mod as { default: unknown }).default : mod;
  const fn = typeof candidate === 'function' ? candidate : null;
  if (!fn) throw new Error(`F1 引擎加载失败：${ENGINE_ID} 未导出可调用工厂`);
  return fn as NlpFactory;
}

let cachedAnalyzer: Analyzer | null = null;
let pendingAnalyzer: Promise<Analyzer> | null = null;

/** 分析器是否已就绪；未就绪说明懒加载还没被触发（启动开销为 0）。 */
export function isAnalyzerLoaded(): boolean {
  return cachedAnalyzer !== null;
}

/**
 * 懒加载入口：只在 F1 首次启用时调用一次。
 * 动态 import 用字面量，保证 esbuild 把引擎真正打进 main.js（不进 external）。
 */
export function loadAnalyzer(): Promise<Analyzer> {
  if (cachedAnalyzer) return Promise.resolve(cachedAnalyzer);
  if (pendingAnalyzer) return pendingAnalyzer;
  pendingAnalyzer = import('compromise/two')
    .then((mod: unknown) => {
      const analyzer: Analyzer = new CompromiseAnalyzer(resolveNlp(mod));
      cachedAnalyzer = analyzer;
      pendingAnalyzer = null;
      return analyzer;
    })
    .catch((error: unknown) => {
      pendingAnalyzer = null;
      throw error;
    });
  return pendingAnalyzer;
}

/** 仅测试使用：清空已加载实例，验证「关闭再启用」重走懒加载链路。 */
export function resetAnalyzerForTest(): void {
  cachedAnalyzer = null;
  pendingAnalyzer = null;
}

/* ------------------------------- 块级缓存 ------------------------------- */

/**
 * 块级分析结果缓存（§3 LRU 200 块）。
 * key 用块内纯文本本身：同一段落滚动反复进出视口时只分析一次。
 * 容量达上限时淘汰最久未使用的条目（Map 的插入顺序 + 命中时删除重插实现 LRU）。
 */
export class CachedAnalyzer implements Analyzer {
  readonly id: string;

  private readonly inner: Analyzer;

  private readonly capacity: number;

  private readonly map = new Map<string, PosSpan[]>();

  private hitCount = 0;

  private missCount = 0;

  constructor(inner: Analyzer, capacity: number) {
    this.inner = inner;
    this.id = inner.id;
    this.capacity = capacity > 0 ? capacity : 1;
  }

  analyze(text: string): PosSpan[] {
    const cached = this.map.get(text);
    if (cached) {
      this.hitCount += 1;
      this.map.delete(text);
      this.map.set(text, cached);
      return cached;
    }
    this.missCount += 1;
    const spans = this.inner.analyze(text);
    if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    this.map.set(text, spans);
    return spans;
  }

  stats(): AnalyzerCacheStats {
    return { hits: this.hitCount, misses: this.missCount, size: this.map.size };
  }

  resetStats(): void {
    this.hitCount = 0;
    this.missCount = 0;
  }
}
