// F3 意群「块级阶梯缩进」（VSTF: Vertical Staircase Text Flow）—— 纯函数层
// 规格来源：技术报告 §4（STAGE 3 layout）、§5.3（F3 意群断句）、§2 C3 / C9。
// 职责边界（务必遵守）：
//   1. 本文件只做「纯文本 → 断点 → 层级 → 切块计划」的计算，**不碰任何 DOM**；
//      真正的 DOM 搬运在 features/chunk.ts（applyChunk / applyChunkAsync）。
//   2. 断点来源抽象为 BreakProvider，本次提供两个实现：
//      - RuleBreakProvider：纯规则启发式（无第三方依赖），渲染主路径默认使用；
//      - HttpBreakProvider：预留的本地服务桩（127.0.0.1:8765），未就绪时 reject，
//        由集成层降级到规则引擎并在状态栏显示「引擎：规则」/「引擎：服务」。
//   3. 断点选点采用「两阶段语法吸附」（见 planChunkBreaks / planSentenceBreaks）：
//      阶段一枚举句内语法边界候选点（介词 / 从属连词 / 关系代词 / 并列连词前，标点后）；
//      阶段二把纯词数窗口的理论断点吸附到最近的候选点，并执行「宁可少断」三约束：
//        a) 吸附后任一侧片段不足 minWordsPerChunk → 放弃该断点；
//        b) 相邻断点间距不足 minWordsPerChunk → 合并，只保留更靠后的那个；
//        c) 句内无任何合法候选 → 整句保持一行（level 0）；仅当单句词数 > 2 × max 时
//           在最接近 max 的词边界上强制断一次，避免整段过长。
//   4. 层级由断点后的「语法标记」启发式推导：句首 level 0；介词 / 从属连词 / 关系代词开头
//      入栈 +1；并列连词开头「层级同前且不入栈」；标点断点沿用当前 depth；上限 3 级；
//      每级 16px（1em）。因断点必然吸附到语法边界，level 与 marker 一一对应。
//      层级值同时写到 data 属性与 CSS 变量上，便于后续直接替换为服务端结果。
// 本文件不依赖 obsidian 包，可在 Node + jsdom 下直接单测。

import { splitSentences, splitWords } from './segment';
import type { ChunkSettings } from './types';

/* ------------------------------ 常量 ------------------------------ */

/** 阶梯行容器的 class（styles.css 与清理逻辑共用）。 */
export const VSTF_LINE_CLASS = 'rdx-vstf-line';
/** 层级 data 属性名（便于外部引擎 / 调试读取）。 */
export const VSTF_LEVEL_ATTR = 'data-rdx-vstf-level';
/** 层级 CSS 变量名（像素缩进由 padding-left 承担，变量仅作语义标记）。 */
export const VSTF_LEVEL_VAR = '--rdx-vstf-level';
/** 每级缩进像素（1em ≈ 16px）。 */
export const VSTF_STEP_PX = 16;
/** 层级上限。 */
export const VSTF_MAX_LEVEL = 3;
/** 本地 spaCy 句法服务：地址 / 探活路径 / 语法候选接口。 */
export const VSTF_SERVICE_BASE = 'http://127.0.0.1:8765';
export const VSTF_HEALTH_PATH = '/health';
/** 句法候选接口：服务端唯一职责是给「语法边界候选 + dep + token + 层级」，不做词数窗口、不做吸附、不做断行。 */
export const VSTF_CANDIDATES_PATH = '/candidates';
/** 探活结果缓存时长（ms）：跨块 / 跨实例复用，避免逐块打扰 /health。 */
const HEALTH_TTL_MS = 30_000;
/** 预取并发上限：与渲染线程共享单进程，过高会让服务端排队反而放大首屏延迟。 */
const PREFETCH_CONCURRENCY = 4;
/** 规划缓存条目上限（进程内内存缓存，FIFO 淘汰）。 */
const CACHE_LIMIT = 2048;

/** 语义边界：并列连词（coordinating conjunctions）—— 层级「同前且不入栈」。 */
const COORDINATORS: readonly string[] = ['and', 'but', 'or', 'nor', 'yet', 'so'];

/** 语义边界：从属连词（subordinators）。 */
const SUBORDINATORS: readonly string[] = [
  'because',
  'although',
  'though',
  'while',
  'whereas',
  'if',
  'unless',
  'since',
  'after',
  'before',
  'when',
  'whenever',
  'where',
  'wherever',
  'whether',
  'than',
  'as',
  'once',
  'until',
  'lest',
  'that',
];

/** 语义边界：关系代词 / 关系副词。 */
const RELATIVES: readonly string[] = ['which', 'that', 'who', 'whom', 'whose'];

/** 语义边界：介词（介词短语起始处）。 */
const PREPOSITIONS: readonly string[] = [
  'for',
  'of',
  'in',
  'on',
  'at',
  'by',
  'with',
  'without',
  'from',
  'to',
  'into',
  'onto',
  'about',
  'over',
  'under',
  'between',
  'among',
  'through',
  'throughout',
  'during',
  'against',
  'across',
  'along',
  'around',
  'behind',
  'beyond',
  'despite',
  'except',
  'inside',
  'outside',
  'near',
  'toward',
  'towards',
  'upon',
  'within',
  'per',
  'via',
];

/**
 * 标点后断点判定用字符集：逗号 / 分号 / 冒号 / 破折号。
 * 阶段一用它把「标点后」也纳入语法候选点（marker = 'punct'）。
 */
const PUNCT_BREAK_AFTER_RE = /[,;:，；：—–]/;

/** 入栈（层级 +1）的起始词集合：从属连词 / 关系代词 / 介词；并列连词不在其中。 */
const NEST_STARTERS: ReadonlySet<string> = new Set<string>([
  ...SUBORDINATORS,
  ...RELATIVES,
  ...PREPOSITIONS,
]);

/** 松弛余量：硬窗口内无语法候选时，允许越过 max 的词数上限（换取更自然的意群）。 */
const SLACK_WORDS = 2;

/** 短语闭包阈值：`of` 左侧片段不足该词数时，不把 of 作为断点候选（`A of B` 不拆）。 */
const OF_MIN_LEFT = 5;

/** 介词集合：境界模糊的纯介词（含 for）—— 行首时**不入栈**，层级沿用当前栈深。 */
const PREP_STARTERS: ReadonlySet<string> = new Set<string>(PREPOSITIONS);

/** 并列连词集合（层级同前，不入栈）。 */
const COORD_STARTERS: ReadonlySet<string> = new Set<string>(COORDINATORS);

/**
 * 不得紧跟其后的字符：句点（缩写、千分位）、连字符/破折号/斜杠、撇号（所有格与缩写）。
 * v0.2 变更：**移除逗号**——逗号是自然意群边界，禁止在其后断行会把断点全部推给语法词，
 * 是 KNOWN_DEVIATIONS 中「标点后未优先断」的直接成因。千分位与缩写由「两词间须有空白」兜住。
 */
const NO_BREAK_AFTER_RE = /[.\-–—/'"'’]/;

/**
 * 断点吸附代价（单位：半词距离）。数值越小越优先被吸附：
 * 紧跟标点（0）> 语法入栈词（1）> 并列连词（2）> 无标记（3）。
 * 注意：首档判据是「该位置是否紧跟标点」（punctAfter），**不是** marker 字段——
 * marker 的优先级是 nest > coordinator > punct，若拿 marker 评分，会让「逗号 + and」
 * 这类位置被记成 coordinator 而输给更远处的介词，出现「介词吊在行尾」的退化。
 */
const BOUNDARY_PENALTY: Record<string, number> = {
  nest: 0,
  punct: 1,
  punctAfter: 1,
  coordinator: 2,
  prep: 3,
  plain: 4,
};

/** 候选断点的吸附代价：从句/关系从句最优，其次标点后、并列、介词，无标记最差。 */
function boundaryPenalty(marker: BreakMarker, punctAfter: boolean): number {
  if (marker === 'nest') return BOUNDARY_PENALTY.nest;
  if (marker === 'punct' || punctAfter) return BOUNDARY_PENALTY.punctAfter;
  return BOUNDARY_PENALTY[marker] ?? BOUNDARY_PENALTY.plain;
}

/**
 * 禁止留在行尾的词（v0.2 新增）：冠词 / 限定词 / 并列连词 / 核心介词 / 助动词。
 * 这些词自身不承载语义重心，挂在行尾会形成「裸功能词碎片」，必须让它们领起下一行或并入下一块。
 * 注意：只作用于**候选枚举**，不进入 isLegalBoundary，避免拖低理论断点密度。
 */
const NO_LINE_END_WORDS: ReadonlySet<string> = new Set<string>([
  // 冠词 / 限定词
  'the', 'a', 'an', 'this', 'these', 'those',
  'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'some', 'any', 'no', 'every', 'each', 'both', 'all', 'either', 'neither',
  // 并列连词（连词须领起新行）
  ...COORDINATORS,
  // 核心介词（介词短语不拆：不许介词吊在行尾）
  'of', 'in', 'on', 'at', 'by', 'with', 'from', 'to', 'into', 'about', 'over', 'under', 'between', 'through', 'for',
  // 助动词 / 系动词
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had',
  'will', 'would', 'can', 'could', 'may', 'might', 'shall', 'should', 'must',
]);

/** 断点前的词是否禁止留在行尾。 */
function isBadLineEnd(word: string): boolean {
  const key = normalizeWord(word);
  return !!key && NO_LINE_END_WORDS.has(key);
}
const WHITESPACE_RE = /\s/;
/** 句末判定：. ! ? 后允许跟一个收尾引号 / 右括号。 */
const SENTENCE_END_RE = /[.!?…]["'”’)\]]*$/;

/* ------------------------------ 类型 ------------------------------ */

/** 一个词在所属段落纯文本流中的区间。 */
interface WordToken {
  from: number;
  to: number;
  text: string;
}

/** 断行规划结果（段落内的纯文本 offset）。 */
export interface ChunkPlan {
  /** 需要断行的纯文本 offset，升序。 */
  breaks: number[];
  /** 规划出的片段数（= breaks 数 + 1，仅统计有词的句子）。 */
  chunkCount: number;
  /** 排除区外的可标注文本长度（0 表示本块不做断行）。 */
  textLength: number;
}

/**
 * 断点处的语法标记类型（两阶段吸附的产物）：
 *   - 'nest'        → 介词 / 从属连词 / 关系代词起首，入栈 +1；
 *   - 'coordinator' → 并列连词起首，层级同前且不入栈；
 *   - 'punct'       → 标点后断行，沿用当前 depth；
 *   - 'sentence'    → 句间断点（前一句句末标点之后），depth 重置为 0；
 *   - 'plain'       → 普通实词起首，仅作为「超长无候选句」的强制兜底断点出现。
 */
export type BreakMarker = 'nest' | 'prep' | 'coordinator' | 'punct' | 'sentence' | 'plain';

/** 一个断点及其推导出的层级。 */
export interface VstfBreak {
  /** 段落纯文本流中的断点 offset（该位置起为新行）。 */
  offset: number;
  /** 该行的阶梯层级，0 ~ VSTF_MAX_LEVEL。 */
  level: number;
  /** 该断点吸附到的语法标记类型（服务端断点可能不带该字段）。 */
  marker?: BreakMarker;
}

/** 一行（由两个断点夹出的区间）。 */
export interface VstfLine {
  from: number;
  to: number;
  level: number;
}

/** 切块计划。 */
export interface VstfPlan {
  lines: VstfLine[];
  breaks: VstfBreak[];
  engine: 'rule' | 'service';
}

/** 行首语法标记的类型。 */
export type StarterKind = 'coordinator' | 'nest' | 'plain';

/**
 * 断点来源抽象：sync 返回该段文本的全部断点与层级。
 * 之所以返回 Promise，是为了给本地服务（HTTP）留出接入位；规则实现内部同步 resolve。
 */
export interface BreakProvider {
  readonly id: 'rule' | 'service';
  sync(text: string, settings: ChunkSettings): Promise<VstfBreak[]>;
}

/**
 * 本地 spaCy 服务给出的「语法边界候选」（服务端不返回断行结论）：
 *   - offset：段内字符偏移，该处起新行（块起首词的起始位置）；
 *   - level：服务端句法层级 0 ~ VSTF_MAX_LEVEL，**仅作诊断**——最终层级统一由
 *     本模块 deriveLevels（marker 驱动）推导，保证规则引擎与 spaCy 引擎口径一致；
 *   - dep / token：spaCy 依存标签（mark / relcl / prep / advcl …）与块起首词，仅用于日志。
 */
export interface ServiceCandidate {
  offset: number;
  level?: number;
  dep?: string;
  token?: string;
}

/* ------------------------------ 规划层（纯文本） ------------------------------ */

/** 归一化起始词（去掉首尾非字母数字字符并小写）。 */
function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * 行首语法标记分类：
 *   - coordinator：并列连词（and / but / or / nor / yet / so / for）→ 层级同前，不入栈；
 *   - nest：从属连词 / 关系代词 / 介词 → 入栈，层级 +1；
 *   - plain：其它（含空串）→ 层级不变。
 */
export function classifyLineStarter(word: string): StarterKind {
  const key = normalizeWord(word);
  if (!key) return 'plain';
  if (COORD_STARTERS.has(key)) return 'coordinator';
  if (NEST_STARTERS.has(key)) return 'nest';
  return 'plain';
}

/**
 * 断点合法性：
 *   1) 两词之间必须存在空白 —— 否则说明它们被 . , - / 撇号粘在一起（well-known / e.g. / 1,000 / don't）；
 *   2) 断点前一个非空白字符不得是 . , - – — / 撇号 —— 避免切在缩写（Dr. / U.S.）、复合词与分数之后。
 */
function isLegalBoundary(text: string, prev: WordToken, next: WordToken): boolean {
  const gap = text.slice(prev.to, next.from);
  if (!WHITESPACE_RE.test(gap)) return false;

  for (let i = prev.to - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (WHITESPACE_RE.test(ch)) continue;
    return !NO_BREAK_AFTER_RE.test(ch);
  }
  return false;
}

/** 把 min/max 规整为可用区间（配置越界时自我修复，保证 2 ≤ min ≤ max）。 */
function normalizeLimits(settings: ChunkSettings): { min: number; max: number } {
  const rawMin = Math.round(Number(settings?.minWordsPerChunk));
  const rawMax = Math.round(Number(settings?.maxWordsPerChunk));
  let min = Number.isFinite(rawMin) && rawMin > 0 ? rawMin : 2;
  let max = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 6;
  if (max < min) max = min;
  if (min > max) min = max;
  if (min < 2) min = 2;
  if (max < 2) max = 2;
  return { min, max };
}

/** 标点后断点判定：offset 前最近的可见字符是否为逗号 / 分号 / 冒号 / 破折号。 */
function isAfterPunct(text: string, offset: number): boolean {
  for (let i = offset - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (WHITESPACE_RE.test(ch)) continue;
    return PUNCT_BREAK_AFTER_RE.test(ch);
  }
  return false;
}

/**
 * 阶段一：枚举句内语法边界候选点。
 * 候选 = 该下标处起新行合法（isLegalBoundary）且行首词是语法标记，或断点紧跟标点：
 *   - 介词之前（in / on / at / with / of / to / about / through / during / despite …）；
 *   - 从属连词之前（because / although / while / if / unless / since / as …）；
 *   - 关系代词 / 引导词之前（which / who / whom / whose / that，含同位语 that 从句）；
 *   - 并列连词之前（and / but / or / nor / yet / so / for）。
 * marker 优先级：语法词（nest）> 并列词（coordinator）> 标点（punct），保证层级与标记一一对应。
 */
export function enumerateGrammarCandidates(
  text: string,
  words: WordToken[],
  start: number,
  end: number
): { index: number; marker: BreakMarker }[] {
  const out: { index: number; marker: BreakMarker }[] = [];
  for (let k = start + 1; k < end; k += 1) {
    if (!isLegalBoundary(text, words[k - 1], words[k])) continue;
    // v0.2 短语闭包（评审 4.1）：of 仍可作候选（`of youth` 独立成行是合法的），
    // 仅当它左侧片段不足 OF_MIN_LEFT 词时剔除 —— `A of B` 这类短结构不再被拆开。
    if (normalizeWord(words[k].text) === 'of' && k - start < OF_MIN_LEFT) continue;
    const kind = classifyLineStarter(words[k].text);
    const punctAfter = isAfterPunct(text, words[k].from);
    let marker: BreakMarker | null = null;
    if (kind === 'nest') {
      // 介词不入栈（裁决）：但 `by which` / `in which` / `of whom` 是「介词 + 关系代词」，
      // 属关系从句，必须保持 nest —— 否则关系从句的层级信号会整体丢失。
      const isPrep = PREP_STARTERS.has(normalizeWord(words[k].text));
      const nextIsRelative = k + 1 < end && RELATIVES.includes(normalizeWord(words[k + 1].text));
      marker = isPrep && !nextIsRelative ? 'prep' : 'nest';
    } else if (kind === 'coordinator') marker = 'coordinator';
    else if (punctAfter) marker = 'punct';
    // v0.2：禁止把裸功能词留在行尾（连词须领起新行、介词短语不拆）。
    // 若该位置同时紧跟标点，则降级为 punct 候选保留（标点已收口，行尾不算悬空）。
    if (marker && marker !== 'punct' && isBadLineEnd(words[k - 1].text)) {
      marker = punctAfter ? 'punct' : null;
    }
    if (marker) out.push({ index: k, marker });
  }
  return out;
}

function planSentenceBreaks(
  words: WordToken[],
  text: string,
  start: number,
  end: number,
  min: number,
  max: number,
  allowed: ReadonlySet<number> | null = null
): number[] {
  const total = end - start;
  if (total <= max) return [];

  // 阶段一的候选来源：
  //   allowed === null  → 规则引擎，由本模块正则枚举语法边界（enumerateGrammarCandidates）；
  //   allowed 为集合   → 服务引擎，阶段一由 spaCy 给出候选 offset，这里只做「属于候选 + 词边界合法」的落地校验。
  // 两种来源进入**同一套阶段二吸附**（吸附 / 合并 / 片段完整性 / 兜底完全复用），保证两引擎断行口径一致。
  let candidates: { index: number; marker: BreakMarker }[];
  if (allowed === null) {
    candidates = enumerateGrammarCandidates(text, words, start, end);
  } else {
    candidates = [];
    for (let k = start + 1; k < end; k += 1) {
      if (!allowed.has(words[k].from)) continue;
      if (!isLegalBoundary(text, words[k - 1], words[k])) continue;
      // 短语闭包与服务引擎共享：of 左侧不足 OF_MIN_LEFT 词时不作为候选
      if (normalizeWord(words[k].text) === 'of' && k - start < OF_MIN_LEFT) continue;
      candidates.push({ index: k, marker: 'plain' });
    }
  }

  // c) 句内无语法候选：短句整句一行（不硬切）；长句继续走窗口，由 plain 兜底按 max 断行，
  //    否则无标点名词列表 / 纯谓语长段会整块超 max。
  if (candidates.length === 0 && total <= max * 2) return [];

  // c2) 候选全部不可用（offset 不在词边界 / 不足 min）：保底强制断一次（贴 max 处），
  //     遵循「宁可少断」——只断 1 次让长句成 2 行，不做无差别 plain 铺开（行首实词会误导读者的意群感）。
  if (candidates.length === 0) {
    let forced = -1;
    let bestGap = Number.POSITIVE_INFINITY;
    for (let k = start + min; k < end; k += 1) {
      if (!isLegalBoundary(text, words[k - 1], words[k])) continue;
      const gap = Math.abs(k - (start + max));
      if (gap < bestGap || (gap === bestGap && k > forced)) {
        forced = k;
        bestGap = gap;
      }
    }
    return forced > start ? [forced] : [];
  }

  // 吸附（v0.2）：由「按理论断点逐个取最近候选」改为**有界窗口贪心**。
  // 从上一断点 cursor 起，优先在硬窗口 [cursor+min, cursor+max] 内选评分最优候选；
  // 硬窗口内无候选时才放宽右界到 end-min（松弛通道），故 max 成为硬约束，超长行只可能出现在松弛路径。
  // 评分 = 距窗口右界的距离 × 2 + 边界代价（紧跟标点最优，其次 nest > coordinator > plain）。
  const claimed: number[] = [];
  const penalties: number[] = candidates.map((c) =>
    boundaryPenalty(c.marker, isAfterPunct(text, words[c.index].from))
  );
  let cursor = start;
  while (end - cursor > max) {
    const lo = cursor + min;
    const target = cursor + max;
    const hiHard = Math.min(target, end - min);
    let pick = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let c = 0; c < candidates.length; c += 1) {
      const idx = candidates[c].index;
      if (idx < lo || idx > hiHard) continue;
      const score = Math.abs(idx - target) * 2 + penalties[c];
      if (score < best || (score === best && idx > pick)) {
        best = score;
        pick = idx;
      }
    }
    if (pick < 0) {
      // 松弛通道（评审：max 硬约束 + 松弛通道）：允许越过 max 至多 SLACK_WORDS 词去够语法候选，
      // 用「少量超长行」换取「不掉进无意义硬切」，超 max 行比例由门禁单独统计。
      const hiSlack = Math.min(target + SLACK_WORDS, end - min);
      for (let c = 0; c < candidates.length; c += 1) {
        const idx = candidates[c].index;
        if (idx < lo || idx > hiSlack) continue;
        const score = Math.abs(idx - target) * 2 + penalties[c];
        if (score < best || (score === best && idx > pick)) {
          best = score;
          pick = idx;
        }
      }
    }
    if (pick < 0) {
      // 松弛通道（极少触发）：窗口内连合法词边界都没有（缩略语 / 连字符密集），
      // 才放宽右界到 end-min 去找语法候选，此类超 max 行单独统计。
      for (let c = 0; c < candidates.length; c += 1) {
        const idx = candidates[c].index;
        if (idx < lo || idx > end - min) continue;
        const score = Math.abs(idx - target) * 2 + penalties[c];
        if (score < best || (score === best && idx > pick)) {
          best = score;
          pick = idx;
        }
      }
    }
    if (pick < 0) break;
    claimed.push(pick);
    cursor = pick;
  }

  // 去重 + b) 合并：间距 < min 时只保留更靠后者
  const merged: number[] = [];
  for (let i = 0; i < claimed.length; i += 1) {
    const idx = claimed[i];
    if (merged.length === 0) {
      merged.push(idx);
      continue;
    }
    const prev = merged[merged.length - 1];
    if (idx - prev < min) merged[merged.length - 1] = idx;
    else merged.push(idx);
  }

  // a) 片段完整性：任一侧（句首 / 句末之外）不足 min 的断点直接放弃
  const kept: number[] = [];
  for (let i = 0; i < merged.length; i += 1) {
    const idx = merged[i];
    const leftEdge = kept.length > 0 ? kept[kept.length - 1] : start;
    if (idx - leftEdge < min) continue;
    if (end - idx < min) continue;
    kept.push(idx);
  }
  return kept;
}

/** 取上一句的最后一个词（用于句间断点合法性判定）；取不到时返回首字符位置。 */
function lastWordOfPrevious(
  sentences: { from: number; to: number }[],
  index: number,
  text: string
): WordToken {
  for (let i = index - 1; i >= 0; i -= 1) {
    const range = sentences[i];
    const words = splitWords(text.slice(range.from, range.to));
    if (words.length > 0) {
      const last = words[words.length - 1];
      return { from: last.from + range.from, to: last.to + range.from, text: last.text };
    }
  }
  return { from: 0, to: 0, text: '' };
}

/** 把服务候选规整为「合法断点起点偏移」集合；未传候选时返回 null（表示走规则引擎的候选枚举）。 */
function buildAllowedOffsets(
  candidates?: readonly ServiceCandidate[] | null
): ReadonlySet<number> | null {
  if (!Array.isArray(candidates)) return null;
  const set = new Set<number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const offset = Math.round(Number(candidates[i]?.offset));
    if (!Number.isFinite(offset) || offset <= 0) continue;
    set.add(offset);
  }
  return set;
}

/**
 * 为一段段落文本规划意群断点。
 * 句子之间也视作天然断点（句末标点保留，断行落在下一句首词之前）。
 * 传入 candidates 时改用服务端（spaCy）候选作为阶段一输入，吸附与兜底逻辑不变。
 */
export function planChunkBreaks(
  text: string,
  settings: ChunkSettings,
  candidates?: readonly ServiceCandidate[] | null
): ChunkPlan {
  const result: ChunkPlan = { breaks: [], chunkCount: 0, textLength: text ? text.length : 0 };
  if (!text || text.trim().length === 0) return result;

  const { min, max } = normalizeLimits(settings);
  const allowed = buildAllowedOffsets(candidates);
  const sentences = splitSentences(text);

  for (let s = 0; s < sentences.length; s += 1) {
    const range = sentences[s];
    const raw = text.slice(range.from, range.to);
    const words: WordToken[] = splitWords(raw).map((w) => ({
      from: w.from + range.from,
      to: w.to + range.from,
      text: w.text,
    }));
    if (words.length === 0) continue;

    // 句与句之间：只要前一句有词，就在本句首词前断行（首句除外）
    if (result.chunkCount > 0) {
      if (isLegalBoundary(text, lastWordOfPrevious(sentences, s, text), words[0])) {
        result.breaks.push(words[0].from);
      }
    }

    const inner = planSentenceBreaks(words, text, 0, words.length, min, max, allowed);
    for (let i = 0; i < inner.length; i += 1) {
      result.breaks.push(words[inner[i]].from);
    }
    // 统计片段数：句子自身至少贡献 1 段
    result.chunkCount += 1 + inner.length;
  }

  result.breaks.sort((a, b) => a - b);
  return result;
}

/* ------------------------------ 层级推导 ------------------------------ */

/** 取 offset 处（含之后第一个非空白字符）开始的那个词；取不到返回空串。 */
export function wordAtOffset(text: string, offset: number): string {
  const match = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*/u;
  let i = offset;
  while (i < text.length && WHITESPACE_RE.test(text[i])) i += 1;
  const rest = text.slice(i);
  const m = rest.match(match);
  if (!m || m.index !== 0) return '';
  return m[0];
}

/**
 * 判定某个断点 offset 的语法标记（不改变层级，纯查询）。
 * 优先级：句间 > nest（从属连词 / 关系代词）> coordinator > punct > prep（介词，不入栈）> plain。
 */
export function markerAt(text: string, offset: number, lineStart = 0): BreakMarker {
  if (!text || offset <= 0 || offset >= text.length) return 'plain';
  const before = text.slice(lineStart, offset);
  if (SENTENCE_END_RE.test(before.trimEnd())) return 'sentence';
  const head = wordAtOffset(text, offset);
  const kind = classifyLineStarter(head);
  if (kind === 'nest') {
    // 介词不入栈（评审裁决：按类别分档，介词不抬层级）。
    // 例外：`by which` / `in which` / `of whom` 是「介词 + 关系代词」，属关系从句，仍按 nest 抬级。
    if (!PREP_STARTERS.has(normalizeWord(head))) return 'nest';
    const headStart = text.indexOf(head, offset);
    const rest = headStart >= 0 ? text.slice(headStart + head.length) : '';
    const nm = rest.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/u);
    return nm && RELATIVES.includes(normalizeWord(nm[0])) ? 'nest' : 'prep';
  }
  if (kind === 'coordinator') return 'coordinator';
  if (isAfterPunct(text, offset)) return 'punct';
  return 'plain';
}

/**
 * 由断点推导阶梯层级。
 * 规则（与 SPEC 一致，层级与 marker 严格一一对应）：
 *   - 句首 / 句间断点之后重置为 level 0（marker = 'sentence'）；
 *   - 行首为介词 / 从属连词 / 关系代词 → 入栈，层级 = 栈深（marker = 'nest'，上限 VSTF_MAX_LEVEL）；
 *   - 行首为并列连词 → 层级 = 当前栈深，且**不入栈**（marker = 'coordinator'）；
 *   - 行首紧跟标点 → 沿用当前栈深（marker = 'punct'）；
 *   - 其它 → 沿用当前栈深（marker = 'plain'，仅出现在超长无候选句的强制兜底断点）。
 */
export function deriveLevels(text: string, breaks: number[]): VstfBreak[] {
  const out: VstfBreak[] = [];
  if (!text || breaks.length === 0) return out;

  let depth = 0;
  let lineStart = 0;
  let prevMarker: BreakMarker | null = null;
  const sorted = breaks.slice().sort((a, b) => a - b);

  for (let i = 0; i < sorted.length; i += 1) {
    const offset = sorted[i];
    if (offset <= 0 || offset >= text.length) continue;

    const marker = markerAt(text, offset, lineStart);

    if (marker === 'sentence') {
      depth = 0;
      out.push({ offset, level: 0, marker });
    } else {
      if (marker === 'nest') depth = Math.min(depth + 1, VSTF_MAX_LEVEL);
      else if (marker === 'prep' && prevMarker === 'prep') depth = Math.min(depth + 1, VSTF_MAX_LEVEL);
      // 介词层级策略（v0.2 定稿）：
      //   - 单个介词（前一断点非 prep）：不抬级，避免功能词虚高；
      //   - 连续 PP 链（前一断点同为 prep，如 `in the room | on the second floor | of the building`）：
      //     抬一级，保留真实的修饰递进层次。
      out.push({ offset, level: Math.min(depth, VSTF_MAX_LEVEL), marker });
    }
    prevMarker = marker;
    lineStart = offset;
  }
  return out;
}

/** 由「断点 + 层级」切出行区间（不依赖 DOM）。 */
export function linesFromBreaks(text: string, breaks: VstfBreak[]): VstfLine[] {
  const length = text ? text.length : 0;
  const clean: VstfBreak[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < breaks.length; i += 1) {
    const offset = breaks[i].offset;
    if (!Number.isFinite(offset)) continue;
    if (offset <= 0 || offset >= length) continue;
    if (seen.has(offset)) continue;
    seen.add(offset);
    const level = Math.max(0, Math.min(VSTF_MAX_LEVEL, Math.round(Number(breaks[i].level) || 0)));
    clean.push({ offset, level });
  }
  clean.sort((a, b) => a.offset - b.offset);

  const lines: VstfLine[] = [];
  let from = 0;
  let level = 0;
  for (let i = 0; i < clean.length; i += 1) {
    lines.push({ from, to: clean[i].offset, level });
    from = clean[i].offset;
    level = clean[i].level;
  }
  lines.push({ from, to: length, level });
  return lines;
}

/** 完整计划：断点 → 层级 → 行区间。传 candidates 走服务引擎，否则走规则引擎。 */
export function planVstfLines(
  text: string,
  settings: ChunkSettings,
  candidates?: readonly ServiceCandidate[] | null
): VstfPlan {
  const engine: 'rule' | 'service' = Array.isArray(candidates) ? 'service' : 'rule';
  const plan = planChunkBreaks(text, settings, candidates);
  const breaks = deriveLevels(text, plan.breaks);
  return { lines: linesFromBreaks(text, breaks), breaks, engine };
}

/* ------------------------------ 引擎实现 ------------------------------ */

/** 纯规则引擎（无第三方依赖，渲染主路径默认使用）。 */
export class RuleBreakProvider implements BreakProvider {
  readonly id = 'rule' as const;

  sync(text: string, settings: ChunkSettings): Promise<VstfBreak[]> {
    return Promise.resolve(this.syncNow(text, settings));
  }

  /** 同步版本：供不走 await 的渲染主路径使用（避免引入新的竞态窗口）。 */
  syncNow(text: string, settings: ChunkSettings): VstfBreak[] {
    return deriveLevels(text, planChunkBreaks(text, settings).breaks);
  }
}

/**
 * 本地 spaCy 句法服务引擎。
 *
 * 职责边界：服务端只做「语法边界候选」（POST /candidates），**不做**词数窗口、不做吸附合并、
 * 不做断行决策；候选拿到后交给与本模块规则引擎**同一套** planVstfLines / planSentenceBreaks 处理，
 * 因此两引擎的断点位置与层级口径天然一致（仅阶段一的候选来源不同）。
 *
 * 时序方案（onPostProcess 同步、fetch 异步）：「异步后重排 + 整篇预取 + 结果缓存」，见 features/chunk.ts applyChunkAsync：
 *   1) 预取：一次拿到整篇所有块的候选（限并发 4），把 N 次串行 RTT 压成 1 批；
 *   2) 缓存：候选 → 断点的规划结果按「窗口参数 + 文本」缓存，逐块 sync 直接命中，不重复请求；
 *   3) 后重排：渲染钩子整体挂起，候选就绪后逐块落地，落地前用「文本快照 + isConnected」校验，
 *      节点已脱离或被重写则丢弃，避免异步回填造成悬空写入；
 *   4) 降级：探活失败 / 请求失败 / 超时 / 无 fetch 时该块 reject，由集成层降级到 RuleBreakProvider。
 *
 * 已知限制：
 *   - 首屏渲染延迟 = 1 次批量候选请求（服务停止时退回规则引擎，延迟 ≈ 1 次探活超时）；
 *   - 服务不可用不会立即重试（探活结果受 TTL 30s 缓存）；集成层在规则引擎分支另有 60s 节流强制重探，
 *     服务恢复后无需重载插件即可切回服务引擎。
 *   - 缓存为进程内内存缓存（上限 2048 条），插件重载即失效，不做持久化。
 */
export class HttpBreakProvider implements BreakProvider {
  readonly id = 'service' as const;

  /** 规划结果缓存：key = 窗口参数 + 原文，value = 断点 + 层级（避免二次吸附）。 */
  private readonly cache = new Map<string, VstfBreak[]>();

  /** 最近一次 prefetch 的真实失败块数（0 表示全部取到）：集成层据此把预取失败计入服务可用性。 */
  prefetchFailures = 0;

  constructor(
    private readonly base: string = VSTF_SERVICE_BASE,
    private readonly timeoutMs = 1200
  ) {}

  /** 探活（带模块级 TTL 缓存）：仅用于「引擎：服务 / 引擎：规则」判定与快速失败。 */
  async probe(force = false): Promise<boolean> {
    const now = Date.now();
    if (!force && serviceHealth && now - serviceHealth.at < HEALTH_TTL_MS) return serviceHealth.ok;
    const f = fetchOf();
    if (!f) {
      serviceHealth = { ok: false, at: now };
      return false;
    }
    let ok = false;
    const ctl = this.makeAbort();
    try {
      const res = await f(`${this.base}${VSTF_HEALTH_PATH}`, {
        method: 'GET',
        signal: ctl ? ctl.signal : undefined,
      });
      ok = Boolean(res && res.ok);
    } catch {
      ok = false;
    } finally {
      this.clearAbort(ctl);
    }
    serviceHealth = { ok, at: Date.now() };
    return ok;
  }

  /**
   * 预取：把整篇所有块文本一次性交给服务，回填规划缓存。
   * 单块失败静默（逐块 sync 时会各自降级到规则引擎），返回值为命中的块数，供诊断。
   * 最近一次预取的真实失败块数记录在 prefetchFailures 上，供集成层把「预取失败」计入可用性判定。
   */
  async prefetch(texts: readonly string[], settings: ChunkSettings): Promise<number> {
    this.prefetchFailures = 0;
    const pending: string[] = [];
    for (let i = 0; i < texts.length; i += 1) {
      const text = texts[i];
      if (!text || text.trim().length === 0) continue;
      if (this.cache.has(cacheKeyOf(text, settings))) continue;
      if (pending.indexOf(text) < 0) pending.push(text);
    }
    if (pending.length === 0) return 0;
    if (!(await this.probe())) {
      // 服务未就绪：整批都算「没取到」，与逐块 sync 的 reject 同源，供集成层降级判定。
      this.prefetchFailures = pending.length;
      return 0;
    }

    let filled = 0;
    let failed = 0;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const text = pending[cursor];
        cursor += 1;
        try {
          const candidates = await this.requestCandidates(text);
          this.remember(text, settings, planVstfLines(text, settings, candidates).breaks);
          filled += 1;
        } catch {
          // 单块预取失败不阻断其它块，逐块 sync 时再走降级；失败块数记入 prefetchFailures。
          failed += 1;
        }
      }
    };
    const workers: Promise<void>[] = [];
    const lanes = Math.min(PREFETCH_CONCURRENCY, pending.length);
    for (let i = 0; i < lanes; i += 1) workers.push(worker());
    await Promise.all(workers);
    this.prefetchFailures = failed;
    return filled;
  }

  async sync(text: string, settings: ChunkSettings): Promise<VstfBreak[]> {
    const hit = this.cache.get(cacheKeyOf(text, settings));
    if (hit) return hit.slice();
    if (!(await this.probe())) throw new Error('vstf service not ready');
    const candidates = await this.requestCandidates(text);
    const breaks = planVstfLines(text, settings, candidates).breaks;
    this.remember(text, settings, breaks);
    return breaks.slice();
  }

  /** 清空规划缓存（设置变更 / 手动重排前调用；探活缓存不受影响）。 */
  clearCache(): void {
    this.cache.clear();
  }

  /** 请求 `POST /candidates`：只取语法边界候选，断行决策留在本地。 */
  private async requestCandidates(text: string): Promise<ServiceCandidate[]> {
    const f = fetchOf();
    if (!f) throw new Error('vstf service unavailable: no fetch');
    const ctl = this.makeAbort();
    try {
      const res = await f(`${this.base}${VSTF_CANDIDATES_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: ctl ? ctl.signal : undefined,
      });
      if (!res || !res.ok) throw new Error(`vstf candidates responded ${res ? res.status : 'n/a'}`);
      const data = (await res.json()) as { candidates?: unknown };
      return normalizeCandidates(data?.candidates);
    } finally {
      this.clearAbort(ctl);
    }
  }

  private remember(text: string, settings: ChunkSettings, breaks: VstfBreak[]): void {
    if (this.cache.size >= CACHE_LIMIT) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(cacheKeyOf(text, settings), breaks.slice());
  }

  private makeAbort(): AbortController | null {
    const g = globalThis as { AbortController?: typeof AbortController };
    if (typeof g.AbortController !== 'function') return null;
    try {
      const ctl = new g.AbortController();
      const timer = setTimeout(() => {
        try {
          ctl.abort();
        } catch {
          // 单个请求 abort 失败不阻断
        }
      }, this.timeoutMs);
      (ctl as unknown as { __timer?: ReturnType<typeof setTimeout> }).__timer = timer;
      return ctl;
    } catch {
      return null;
    }
  }

  private clearAbort(ctl: AbortController | null): void {
    if (!ctl) return;
    const timer = (ctl as unknown as { __timer?: ReturnType<typeof setTimeout> }).__timer;
    if (timer) clearTimeout(timer);
  }
}

/** 探活结果（模块级，跨 provider 实例共享）。 */
let serviceHealth: { ok: boolean; at: number } | null = null;

/** 清空探活缓存：测试隔离用，也用于服务重启后强制重探。 */
export function resetVstfServiceHealth(): void {
  serviceHealth = null;
}

/** 取全局 fetch（Node / jsdom / Obsidian 渲染进程下均为 globalThis.fetch）。 */
function fetchOf(): typeof fetch | null {
  const f = (globalThis as { fetch?: typeof fetch }).fetch;
  return typeof f === 'function' ? f : null;
}

/** 缓存键：窗口参数 + 原文（同一段文本在不同 min/max 下结果不同）。 */
function cacheKeyOf(text: string, settings: ChunkSettings): string {
  const { min, max } = normalizeLimits(settings);
  return `${min}:${max}\u0000${text}`;
}

/** 取出候选数组并做防御性规整（非法项丢弃，level 裁剪到 [0, VSTF_MAX_LEVEL]）。 */
function normalizeCandidates(raw: unknown): ServiceCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceCandidate[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as { offset?: unknown; level?: unknown; dep?: unknown; token?: unknown };
    const offset = Number(item?.offset);
    if (!Number.isFinite(offset) || offset <= 0) continue;
    const levelRaw = Number(item?.level);
    const level = Number.isFinite(levelRaw)
      ? Math.max(0, Math.min(VSTF_MAX_LEVEL, Math.round(levelRaw)))
      : 0;
    out.push({
      offset: Math.round(offset),
      level,
      dep: typeof item?.dep === 'string' ? item.dep : '',
      token: typeof item?.token === 'string' ? item.token : '',
    });
  }
  out.sort((a, b) => a.offset - b.offset);
  return out;
}
