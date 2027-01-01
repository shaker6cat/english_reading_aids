// F3 意群「块级阶梯缩进」（VSTF: Vertical Staircase Text Flow）—— 纯函数层
// 规格来源：技术报告 §4（STAGE 3 layout）、§5.3（F3 意群断句）、§2 C3 / C9。
// 职责边界（务必遵守）：
//   1. 本文件只做「纯文本 → 断点 → 层级 → 切块计划」的计算，**不碰任何 DOM**；
//      真正的 DOM 搬运在 features/chunk.ts（applyChunk / applyChunkAsync）。
//   2. 断点来源抽象为 BreakProvider，本次提供两个实现：
//      - RuleBreakProvider：纯规则启发式（无第三方依赖），两阶段吸附 + 单调栈深层级；
//      - HttpBreakProvider：本地 spaCy 服务（127.0.0.1:8765），未就绪时 reject，
//        由集成层降级到规则引擎并在状态栏显示「引擎：规则」/「引擎：服务」。
//        v2 起服务返回 span/kind/strength + 权威 level，走**服务专属**规划器
//        （planStructuredBreaks + deriveServiceLevels）；v1 契约与规则引擎仍共用下方
//        的窗口吸附，保证旧服务 / 测试桩不回归。见「v2 服务结构契约」小节。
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
/** 句法候选接口：服务端给「成分结构（span/kind/strength）+ dep/token + 权威层级」，不做词数窗口、不做吸附、不做断行。 */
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

/** 松弛余量：硬窗口内无语法候选时，允许越过 max 的词数上限（换取更自然的意群）。
 *  S19 后仅规则引擎 / v1 契约路径继续使用；v3 结构路径已改为软成本（见下）。 */
const SLACK_WORDS = 2;

/** S19：max 窗口软成本 —— 候选每超出 max 一词扣除的分数。
 *  选点目标函数从「硬窗口 + 距离排序」改为 score = rank − λ·max(0, 超出词数)：
 *  高分从句边界允许比弱边界多付 λ/词 的成本，「7 词完美从句」不再被迫让位给
 *  「6 词半截介词短语」（S15 审计遗留项）。 */
const SOFT_MAX_LAMBDA = 0.3;

/** S19：软成本选点的分数下限 —— 低于它的候选不参与选点（宁可让行超出 max，
 *  也不在弱边界硬切；取代旧 v3 pick 的 to−min 强制兜底）。 */
const SOFT_MIN_SCORE = 0.12;

/** 从句级成分的依存集合：这些成分的 subtree 允许内部补版式断（S19，见
 *  buildStructuredCandidates 的成分完整优先判据）。 */
const CLAUSE_COMPONENT_DEPS: ReadonlySet<string> = new Set([
  'relcl', 'acl', 'advcl', 'ccomp', 'xcomp', 'csubj', 'csubjpass', 'mark',
]);

/** v3 默认语义阈值 / 版式目标词数；运行态由 /candidates meta（/config 热更新）覆盖。 */
const DEFAULT_SERVICE_SENSE_THRESHOLD = 0.45;
const DEFAULT_LAYOUT_TARGET_WORDS = 6;
/**
 * 运行态服务参数：HttpBreakProvider 消费 /candidates meta 写入，服务未连通时回退默认值。
 * 这样 /config 的 senseThreshold / layoutTargetWords 才真正参与选点，而非纸面配置。
 */
const runtimeServiceConfig = {
  senseThreshold: DEFAULT_SERVICE_SENSE_THRESHOLD,
  layoutTargetWords: DEFAULT_LAYOUT_TARGET_WORDS,
};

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
  // 关系词 / 从属标记（定语从句引导词必须领起新行，不能吊在上一行尾）
  ...RELATIVES,
  // 核心介词（介词短语不拆：不许介词吊在行尾）
  'of', 'in', 'on', 'at', 'by', 'with', 'from', 'to', 'into', 'about', 'over', 'under', 'between', 'through', 'for',
  // 助动词 / 系动词
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had',
  'will', 'would', 'can', 'could', 'may', 'might', 'shall', 'should', 'must',
]);

/** 断点前的词是否禁止留在行尾。 */
/**
 * spaCy 依存标签 → 断点标记的分档映射（服务引擎专用）。
 * 分档与规则引擎的 boundaryPenalty 对齐：nest 最优、coordinator 次之、prep 再次、plain 兜底。
 * 这样服务的 dep 才真正参与「阶段二吸附」的评分，否则候选一律按 plain 处理、语法信号全丢。
 */
const DEP_NEST: ReadonlySet<string> = new Set<string>([
  'advcl', 'acl', 'relcl', 'ccomp', 'xcomp', 'csubj', 'csubjpass', 'mark', 'dep',
]);
const DEP_COORD: ReadonlySet<string> = new Set<string>(['cc', 'conj', 'preconj']);
const DEP_PREP: ReadonlySet<string> = new Set<string>(['prep', 'agent']);
/** 服务端主动给出的句读边界候选（, ; : — 之后），按 punct 计分而非 plain。 */
const DEP_PUNCT: ReadonlySet<string> = new Set<string>(['punct']);
/** 服务端标记的主句核心谓词锚点：层级回到主干（0）。 */
const DEP_TRUNK: ReadonlySet<string> = new Set<string>(['root']);

/** 把 spaCy 的 dep 归一化为断点标记；`acl:relcl` 这类子类型取主类。 */
export function depToMarker(dep?: string): BreakMarker {
  const raw = (dep || '').toLowerCase();
  const base = raw.split(':')[0];
  if (DEP_TRUNK.has(base)) return 'trunk';
  if (DEP_PUNCT.has(base)) return 'punct';
  if (DEP_NEST.has(base)) return 'nest';
  if (DEP_COORD.has(base)) return 'coordinator';
  if (DEP_PREP.has(base)) return 'prep';
  return 'plain';
}

function isBadLineEnd(word: string): boolean {
  const key = normalizeWord(word);
  return !!key && NO_LINE_END_WORDS.has(key);
}

/**
 * 不可从内部拆开的多词功能词短语（从属/比较/关联标记）。
 * 行尾词表只能拦住「介词吊在行尾」，拦不住「was built as / if Suspicion...」这类
 * 把 as if 从中间劈开的断点 —— 断点前一词是实词，行尾检查放行。
 * 这里按短语闭包直接否决该位置作为候选，规则与服务两引擎共享同一口径。
 */
const FIXED_PHRASES: readonly (readonly string[])[] = [
  ['as', 'if'], ['as', 'though'], ['as', 'long', 'as'], ['as', 'soon', 'as'],
  ['as', 'well', 'as'], ['as', 'far', 'as'],
  ['even', 'if'], ['even', 'though'], ['so', 'that'], ['such', 'that'],
  ['in', 'order', 'to'], ['rather', 'than'], ['no', 'longer'],
  ['not', 'only'], ['at', 'least'], ['in', 'front', 'of'],
  ['according', 'to'], ['because', 'of'], ['instead', 'of'], ['in', 'spite', 'of'],
];

/** 断点在 k 处是否落在某个固定功能词短语内部（内部断开会破坏语法标记的完整性）。 */
function isInsideFixedPhrase(words: WordToken[], start: number, k: number, end: number): boolean {
  for (const phrase of FIXED_PHRASES) {
    for (let off = 1; off < phrase.length; off += 1) {
      const s = k - off;
      if (s < start) continue;
      if (s + phrase.length > end) continue;
      let hit = true;
      for (let j = 0; j < phrase.length; j += 1) {
        if (normalizeWord(words[s + j].text) !== phrase[j]) {
          hit = false;
          break;
        }
      }
      if (hit) return true;
    }
  }
  return false;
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
 *   - 'plain'       → 普通实词起首，仅作为「超长无候选句」的强制兜底断点出现；
 *   - 'trunk'       → 主句核心谓词起首（服务端 root 锚点），depth 重置为 0。
 */
export type BreakMarker =
  | 'nest'
  | 'prep'
  | 'coordinator'
  | 'punct'
  | 'sentence'
  | 'plain'
  | 'trunk';

/** 一个断点及其推导出的层级。 */
export interface VstfBreak {
  /** 段落纯文本流中的断点 offset（该位置起为新行）。 */
  offset: number;
  /** 该行的阶梯层级，0 ~ VSTF_MAX_LEVEL。 */
  level: number;
  /** 该断点吸附到的语法标记类型（服务端断点可能不带该字段）。 */
  marker?: BreakMarker;
  /** v3：sense = 语义断点（结构分数达标，可改变层级）；layout = 版式补断（继承上一行层级）。 */
  type?: 'sense' | 'layout';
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
  /** v2 起为**权威层级**（可升可降）；v1 仅作诊断。 */
  level?: number;
  dep?: string;
  token?: string;
  /** 硬断点（分号 / 冒号 / 破折号之后、逗号后关系代词、句读后主干谓语）：不得被词数窗口合并掉。 */
  hard?: boolean;
  /** 主干锚点：该位置是主句核心谓词，层级拉回 0。 */
  root?: boolean;
  /** v2：成分完整区间 [start, end)（字符 offset，半开）。 */
  span?: [number, number] | number[];
  /** v2：成分类型 trunk / clause / coord / pp / punct / chunk / plain。 */
  kind?: string;
  /** v2：断点强度 0..4，4 最强；v3 由连续 score 取代，仅作兼容保留。 */
  strength?: number;
  /** v3：连续判别分 0..1，由 spaCy 结构特征合成，是服务模式选点的唯一依据。 */
  score?: number;
  /** v3：真实 token.subtree 成分区间 [start, end)（字符 offset，半开）。 */
  constituent?: [number, number] | number[];
  /** v3：真实成分词数，用于成分完整优先判定。 */
  spanWords?: number;
  /** v3：clause / trunk / inherit —— 只有前两者可改变缩进层级，inherit 继承上一行。 */
  levelRole?: string;
  /** v3（S18）：断点左邻词是否「不能收尾」（服务端依存判断：det/mark/aux/cc/prt/带补语 prep/关系代词）。 */
  leftBad?: boolean;
}

/**
 * 服务端给出的「原子名词块」区间（段内字符 offset，半开区间 [start, end)）。
 * 块内禁止断行：`Prince of Abyssinia` / `the promises of youth` 这类
 * 「名词 + of + 名词」是完整名词短语，从内部断开会把同位语头衔劈成两半。
 */
export interface ServiceAtom {
  start: number;
  end: number;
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

/** 阶段一产物：候选下标 + 吸附标记 + 是否硬断点。 */
interface SentenceCandidate {
  index: number;
  marker: BreakMarker;
  hard: boolean;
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
/** 硬断点允许夹在词间的标点：分号 / 冒号 / 破折号 / 逗号（逗号只由服务端在
 * 「逗号 + 关系代词」「逗号 + 主干谓词」时标 hard）。破折号常常**不带空格**
 * （`his course—whose bounty`），因此硬断点不能走 isLegalBoundary 的
 * 「两词间必须有空白」约束。
 */
const HARD_GAP_RE = /[;:—–,]/;

/**
 * 硬断点位置是否可断：两词之间必须只隔着硬标点 / 空白 / 逗号，不得夹带字母数字。
 * 例：`hope; who`（gap='; '）、`course—whose`（gap='—'）、`morrow, attend`（gap=', '）。
 */
function isHardBoundary(text: string, prev: WordToken, next: WordToken): boolean {
  const gap = text.slice(prev.to, next.from);
  if (!HARD_GAP_RE.test(gap)) return false;
  return !/[\p{L}\p{N}]/u.test(gap);
}

/** offset 是否严格落在某个原子名词块内部（落在块首是合法断点）。 */
function isInsideAtom(atoms: readonly ServiceAtom[] | null | undefined, offset: number): boolean {
  if (!atoms || atoms.length === 0) return false;
  for (let i = 0; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (!atom) continue;
    if (atom.start < offset && offset < atom.end) return true;
  }
  return false;
}

/** 阶段一：枚举句内语法边界候选点。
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
    // 固定功能词短语不得从内部拆开（as if / so that / rather than ...），两引擎同口径
    if (isInsideFixedPhrase(words, start, k, end)) continue;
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

/* ---------------------- v2 服务结构契约（成分完整优先） ----------------------
 * 架构审查 2026-12-30 的 P0 修复：v1 把 spaCy 候选降级为「允许断在哪」的白名单，
 * 真正决策者是 `|idx-target|*2 + penalty` 的 6 词窗口吸附，语法信号最多抵消 2 词距离差，
 * 于是 who / which 这类嵌套从句起点必输给靠窗口右界的 ccomp / plain。
 * v2 服务端给出 span / kind / strength 与权威 level，本层改为：
 *   ① 选点按「强度降序 → 同强度最靠左」，词数窗口只作 [min,max] 约束，不再是目标函数；
 *   ② 强度 ≥2 且成分 span 不超 max 的候选，其内部次级候选被抑制（成分完整优先）；
 *   ③ 层级直接取服务端 level（可升可降），不再由单调栈深重算。
 * 规则引擎与 v1 契约（旧服务 / 测试桩）完全不受影响，继续走原吸附逻辑。
 * -------------------------------------------------------------------------- */

/** 服务专属候选：词下标 + 强度 + 权威层级 + 成分区间。 */
interface StructuredCandidate {
  index: number;
  offset: number;
  strength: number;
  /** v3：连续判别分（0..1）；v2 回落为 strength/4。选点比较统一用它。 */
  rank: number;
  level: number;
  hard: boolean;
  root: boolean;
  marker: BreakMarker;
  /** 服务端原始依存关系（relcl / acl / ccomp / ...）；关系从句可紧跟先行词成行（S16）。 */
  dep: string;
  /** span 终点对应的词下标（不含）；缺省为句末。 */
  spanEndIndex: number;
  /** 成分词数（= spanEndIndex - index）。 */
  spanWords: number;
  /** S19：span 是否来自服务端真 subtree 区间（v3 constituent）。 */
  consFromServer: boolean;
  /** 落在某个「短的完整成分」内部且强度不高于该成分，选点时抑制。 */
  suppressed: boolean;
  /** S18：断点左邻词是否「不能收尾」。v3 由服务端依存判断（leftBad），
   *  非 v3 / 旧服务端回落为词表 isBadLineEnd（规则引擎语义保留）。 */
  leftBad: boolean;
}

/**
 * 断点左侧只剩 1 词时是否仍可成行（S16）。
 * 关系从句锚点（relcl / acl）紧跟先行词是最标准的「先行词 / 定语从句」排法：
 * 只有把先行词单独留在 L0、定语从句整体缩进，读者才看得见「主语是谁、谓语在哪」。
 * 其余从句（ccomp / advcl …）不放宽 —— `said / that ...` 这类把动词留在行尾的切分
 * 仍然必须被 min 词数挡住。
 */
function allowsShortLeft(c: StructuredCandidate, start: number, min: number): boolean {
  const gap = c.index - start;
  if (gap >= min) return true;
  return gap === 1 && (c.dep === 'relcl' || c.dep === 'acl');
}

/** v2 契约是否生效：服务端至少给出一个带 strength 的候选。 */
function hasServiceStructure(candidates?: readonly ServiceCandidate[] | null): boolean {
  if (!Array.isArray(candidates)) return false;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (Number(c?.strength) === Number(c?.strength) && c?.strength !== undefined) return true;
    if (typeof c?.score === 'number') return true;
  }
  return false;
}

/** v3 契约是否生效：服务端给出连续 score。v2 只给 5 档整数 strength。 */
function hasServiceV3(candidates?: readonly ServiceCandidate[] | null): boolean {
  if (!Array.isArray(candidates)) return false;
  for (let i = 0; i < candidates.length; i += 1) {
    if (typeof candidates[i]?.score === 'number') return true;
  }
  return false;
}

/** 字符 offset → 词下标（offset 由 spaCy 给出，落在 token.idx，与 words[k].from 对齐）。 */
function indexAtOffset(words: WordToken[], offset: number, start: number, end: number): number {
  for (let k = start; k < end; k += 1) {
    if (words[k].from === offset) return k;
  }
  return -1;
}

/**
 * 构造服务专属候选：合法性沿用 v1 口径，但不因「行尾裸功能词」丢弃授权位置，只降强度。
 * S19：不再接收 max —— 成分完整优先的判据已改为服务端成分区间（consFromServer），
 * 词数上限不参与候选构造。
 */
function buildStructuredCandidates(
  text: string,
  words: WordToken[],
  start: number,
  end: number,
  candidates: readonly ServiceCandidate[],
  atoms: readonly ServiceAtom[] | null,
  v3: boolean
): StructuredCandidate[] {
  const out: StructuredCandidate[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const offset = Math.round(Number(c?.offset));
    if (!Number.isFinite(offset) || offset <= 0) continue;
    const idx = indexAtOffset(words, offset, start, end);
    if (idx <= start || idx >= end) continue;
    const hard = c.hard === true || c.root === true;
    // 只有「标点型硬断点」才需要放宽 isLegalBoundary（允许无空格破折号）；
    // trunk / root 主干锚点是普通词边界，仍走空白约束，否则会被 isHardBoundary 误杀。
    const punctHard = hard && !(c.root === true || c.kind === 'trunk');
    if (punctHard ? !isHardBoundary(text, words[idx - 1], words[idx]) : !isLegalBoundary(text, words[idx - 1], words[idx])) {
      continue;
    }
    if (!hard && isInsideAtom(atoms, words[idx].from)) continue;
    // S18：客户端不再对服务端候选行使「词面否决权」。旧的两条规则：
    //   · OF_MIN_LEFT —— `of` 左侧不足 5 词就删候选（词数猜语法，S15 实测参与制造 7-8 词长行）
    //   · 客户端 FIXED_PHRASES —— 与服务端 atoms 重复，且含服务端故意排除的 rather than，
    //     会覆盖服务端的比较从句判断
    // 服务端已是唯一的语法决策方：候选是否成立由 /candidates 的授权决定。
    // （规则引擎路径 enumerateGrammarCandidates / planSentenceBreaks 的同名规则不动。）

    let strength = Math.max(0, Math.min(4, Math.round(Number(c?.strength) || 0)));
    const scoreRaw = typeof c?.score === 'number' ? c.score : NaN;
    let rank = v3 && Number.isFinite(scoreRaw)
      ? Math.max(0, Math.min(1, scoreRaw))
      : strength / 4;
    // S18：行尾合法性不再按词形猜。v3 契约读服务端依存判断（leftBad 字段：
    // det/poss/mark/aux/cc/prt 领起成分、带补语 prep 与宾语不可拆、悬空 prep
    // **可以**收尾——`lived in` 黏合收尾正是正确切法、关系代词领起 relcl）。
    // 字段缺失（旧服务端）或非 v3 回落为词表判断，保持旧行为。
    const leftBad =
      c?.leftBad === true || c?.leftBad === false
        ? c.leftBad
        : !isAfterPunct(text, words[idx].from) && isBadLineEnd(words[idx - 1].text);
    if (!hard && rank > 0 && leftBad) {
      strength = 0;
      rank = Math.min(rank, 0.1); // 劣后而非丢弃：位置仍由 spaCy 授权，避免候选归零后越权硬切
    }
    const rawLevel = Number(c?.level);
    const level = Number.isFinite(rawLevel) ? Math.max(0, Math.min(VSTF_MAX_LEVEL, Math.round(rawLevel))) : 0;
    // v3 用真 subtree 成分区间做「成分完整优先」判定；近似 span（下一个强候选 offset）
    // 会把不属于该成分的位置圈进去，实测会把 `who stayed behind`（score 0.8）错误抑制。
    const cons = Array.isArray(c?.constituent) ? c.constituent : null;
    const span = v3 && cons ? cons : (Array.isArray(c?.span) ? c.span : null);
    // S19：span 是否来自服务端真 subtree（v3 constituent）——
    // 「成分完整优先」的判据从「spanWords <= max」换成它：词数上限是版式偏好，
    // 不该决定哪些成分算完整；完整性是结构事实（服务端授权的成分区间）。
    const consFromServer = v3 && cons !== null;
    const spanEnd = span ? Math.round(Number(span[1])) : -1;
    let spanEndIndex = end;
    if (Number.isFinite(spanEnd) && spanEnd > offset) {
      for (let k = idx + 1; k < end; k += 1) {
        if (words[k].from >= spanEnd) {
          spanEndIndex = k;
          break;
        }
      }
    }
    out.push({
      index: idx,
      offset,
      strength,
      rank,
      level,
      hard,
      leftBad,
      root: c.root === true,
      marker: c.root === true ? 'trunk' : depToMarker(c?.dep),
      dep: String(c?.dep || '').toLowerCase(),
      spanEndIndex,
      spanWords: spanEndIndex - idx,
      consFromServer,
      suppressed: false,
    });
  }
  out.sort((a, b) => a.index - b.index);
  // 成分完整优先：完整成分（服务端真 subtree 区间）内部的次级候选不让参与选点。
  // S19 两步走：判据从「spanWords <= max」（词数上限是版式偏好）改为结构判据 ——
  //   · 外层是**短语级/主干成分**（pp / coord / chunk / punct / trunk）→ 整体不可拆，
  //     内部次级候选一律抑制（动词-宾语、名词-介词短语不劈开）；
  //   · 外层是**从句级成分**（relcl / acl / advcl / ccomp / xcomp / mark）→ 允许
  //     内部在合法位置补版式断（长从句内部不补断会产生 10+ 词超长行，实测）。
  // 高分内部候选（≥ senseThreshold）仍会以语义锚点身份参与选点，不受抑制影响。
  const isClauseDep = (dep: string): boolean =>
    CLAUSE_COMPONENT_DEPS.has(dep.split(':')[0]);
  for (let i = 0; i < out.length; i += 1) {
    const c = out[i];
    for (let j = 0; j < i; j += 1) {
      const a = out[j];
      if (a.rank < 0.5 || !a.consFromServer || a.root || isClauseDep(a.dep)) continue;
      if (c.index >= a.spanEndIndex) continue;
      if (c.rank <= a.rank) {
        c.suppressed = true;
        break;
      }
    }
  }
  return out;
}

/** 断点合并 + 片段完整性（v1/v2 共用口径，硬断点优先保留）。 */
function finalizeBreaks(
  claimed: number[],
  hardIdx: number[],
  start: number,
  end: number,
  min: number,
  tightIdx?: ReadonlySet<number>
): number[] {
  const hardSet = new Set<number>(hardIdx);
  const tightSet = tightIdx ?? new Set<number>();
  const ordered = claimed.concat(hardIdx).sort((a, b) => a - b);
  const merged: number[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const idx = ordered[i];
    if (merged.length === 0) {
      merged.push(idx);
      continue;
    }
    const prev = merged[merged.length - 1];
    if (idx === prev) continue;
    if (idx - prev < min) {
      if (hardSet.has(idx)) merged[merged.length - 1] = idx;
      else if (hardSet.has(prev)) continue;
      else merged[merged.length - 1] = idx;
    } else merged.push(idx);
  }
  const kept: number[] = [];
  for (let i = 0; i < merged.length; i += 1) {
    const idx = merged[i];
    const leftEdge = kept.length > 0 ? kept[kept.length - 1] : start;
    if (idx - leftEdge < min) {
      // 硬断点与「先行词 + 关系从句」锚点允许左侧只有 1 词（S16）。
      if ((hardSet.has(idx) || tightSet.has(idx)) && idx - leftEdge >= 1) kept.push(idx);
      continue;
    }
    if (end - idx < min && !hardSet.has(idx)) continue;
    kept.push(idx);
  }
  return kept;
}

/**
 * v2 服务专属断行规划：从左到右贪心，强度优先、同强度取最靠左。
 * 词数窗口仅作为 [cursor+min, cursor+max] 的**约束**，不再进入目标函数。
 */
function planStructuredBreaks(
  words: WordToken[],
  text: string,
  start: number,
  end: number,
  min: number,
  max: number,
  candidates: readonly ServiceCandidate[],
  atoms: readonly ServiceAtom[] | null
): number[] {
  // S19：`total <= max 直接返回 []` 已删除 —— 短句内部若有清晰从句/主干边界
  // 也应断行（sense / hard 锚点先行占位），词数窗口只在下方软成本里参与。
  const sc = buildStructuredCandidates(text, words, start, end, candidates, atoms, hasServiceV3(candidates));
  if (sc.length === 0) return []; // 无授权候选：宁可整句一行，不越权硬切

  // 先行词单独成行的放宽集合（S16）：关系从句锚点距句首 1 词也允许（`Ye / who listen ...`）。
  const tightIdx = new Set<number>();
  for (const c of sc) {
    if (!c.hard && c.index - start === 1 && end - c.index >= min && allowsShortLeft(c, start, min)) {
      tightIdx.add(c.index);
    }
  }
  const hardIdx = sc
    .filter((c) => c.hard && (c.index - start >= min || tightIdx.has(c.index)) && end - c.index >= min)
    .map((c) => c.index)
    .sort((a, b) => a - b);

  const pick = (cursor: number, to: number): number => {
    const lo = cursor + min;
    const target = cursor + max;
    const hi = to - min;
    // S19 软成本选点（v3）：score = rank − λ·max(0, idx − target)，
    // 在整个 [cursor+min, to−min] 一次搜索。词数不再圈定搜索范围，
    // 只通过 λ 进入目标函数；三段式硬窗口（target → target+SLACK → to−min）
    // 与「最后允许被抑制候选」的分阶段兜底随之取消。
    const scan = (allowSuppressed: boolean, respectFloor: boolean, excludeLeftBad: boolean): number => {
      let best = -1;
      // 注意必须初始化为 -Infinity：兜底通道允许负分（rank − λ·超出词数可以为很小的负值），
      // 若用 -1 起步，负分候选会被静默吞掉，实测在 max=3 时产生 11 词长行（S19）。
      let bestScore = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < sc.length; i += 1) {
        const c = sc[i];
        if (c.index < lo || c.index > hi || c.index <= cursor) continue;
        if (c.suppressed && !allowSuppressed) continue;
        if (excludeLeftBad && c.leftBad) continue;
        const score = c.rank - SOFT_MAX_LAMBDA * Math.max(0, c.index - target);
        if (respectFloor && score < SOFT_MIN_SCORE) continue;
        if (score > bestScore || (score === bestScore && c.index < best)) {
          best = c.index;
          bestScore = score;
        }
      }
      return best;
    };
    // ① 达标候选：分数 ≥ 下限且未被抑制，位置与强度完全由结构分数 + λ 软成本决定。
    const p1 = scan(false, true, false);
    if (p1 >= 0) return p1;
    // ② 兜底推进：无达标候选时放开「被抑制」（被抑制的仍是 spaCy 授权位置 ——
    //    外层成分 span 偶尔覆盖整段，若兜底也回避它们，段内就只剩远端候选，
    //    实测产生 12 词长行），但在**非 leftBad** 的授权位置里选最高分者封顶行长；
    //    leftBad 候选（行尾会劈开成分）不兜底，宁可超长。
    const p2 = scan(true, false, true);
    if (p2 >= 0) return p2;
    return -1; // 剩余只有 leftBad 候选：拒绝选点，本段保持整行（宁可超长不裸尾）
  };

  // v3 语义锚点硬保底：结构分数达标的从句/主干边界先占位，再让窗口补版式断点。
  // 否则 `while (to - cursor > max)` 会在行长未超限的短行里直接停止，高分从句
  // （实测 `who stayed behind`，score 0.80）根本进不了选点窗口。
  const senseIdx = sc
    .filter(
      (c) =>
        !c.hard &&
        c.rank >= runtimeServiceConfig.senseThreshold &&
        (c.index - start >= min || tightIdx.has(c.index)) &&
        end - c.index >= min
    )
    .map((c) => c.index);
  // 锚点冲突消解：hard 与 sense 相距不足 min 词时，保留结构分数更高者。
  // 实测 `that had previously operated`（clause 0.850）被紧邻 1 词的 trunk 锚点
  // （0.430）在 finalizeBreaks 的「近邻硬断点优先」里挤掉，断点落在关系代词
  // that 之后形成裸功能词行尾；此处让高分语义锚点胜出，版式不再被低分主干误判带偏。
  const rankByIndex = new Map<number, number>();
  const leftBadByIndex = new Map<number, boolean>();
  for (const c of sc) {
    rankByIndex.set(c.index, c.rank);
    leftBadByIndex.set(c.index, c.leftBad);
  }
  const hardIdxEffective = hardIdx.map((h) => {
    const near = senseIdx.find((s) => s !== h && Math.abs(s - h) < min);
    if (near === undefined) return h;
    // 只在该 hard 会留下裸功能词行尾、且邻近语义锚点分数明显更高时，把断点吸附过去。
    // 不删断点（保持召回），只改位置；避免把主干锚点整个挤掉造成阶梯/召回回归。
    // S18：裸功能词行尾判断改读服务端依存字段 leftBad（词表仅非 v3 兜底）。
    if (!leftBadByIndex.get(h)) return h;
    return (rankByIndex.get(h) ?? 0) + 0.05 < (rankByIndex.get(near) ?? 0) ? near : h;
  });
  const anchors = Array.from(new Set([...hardIdxEffective, ...senseIdx])).sort((a, b) => a - b);
  const bounds: number[] = [start, ...anchors, end];
  const claimed: number[] = senseIdx.slice();
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const to = bounds[i + 1];
    let cursor = bounds[i];
    while (to - cursor > max) {
      const p = pick(cursor, to);
      if (p < 0) break;
      claimed.push(p);
      cursor = p;
    }
  }
  return finalizeBreaks(claimed, hardIdxEffective, start, end, min, tightIdx);
}

function planSentenceBreaks(
  words: WordToken[],
  text: string,
  start: number,
  end: number,
  min: number,
  max: number,
  allowed: ReadonlyMap<number, BreakMarker> | null = null,
  hardOffsets: ReadonlySet<number> | null = null,
  atoms: readonly ServiceAtom[] | null = null,
  structuredCandidates: readonly ServiceCandidate[] | null = null
): number[] {
  // v2/v3 契约：结构锚点在先、词数窗口退为软成本，所以 structured 路径必须
  // 在 `total <= max` 早退**之前**分派 —— 短句内部有清晰从句/主干边界时同样断行
  // （S19：原早退把 ≤6 词句子的强结构边界整个吞掉）。
  // v1 契约与规则引擎继续走下方「两阶段吸附」与短句早退，行为逐字节不变。
  if (structuredCandidates) {
    return planStructuredBreaks(words, text, start, end, min, max, structuredCandidates, atoms);
  }

  const total = end - start;
  if (total <= max) return [];

  // 阶段一的候选来源：
  //   allowed === null  → 规则引擎，由本模块正则枚举语法边界（enumerateGrammarCandidates）；
  //   allowed 为集合   → 服务引擎，阶段一由 spaCy 给出候选 offset，这里只做「属于候选 + 词边界合法」的落地校验。
  // 两种来源进入**同一套阶段二吸附**（吸附 / 合并 / 片段完整性 / 兜底完全复用），保证两引擎断行口径一致。
  let candidates: SentenceCandidate[];
  // 放宽候选：只放宽「行尾裸功能词」这一条（降级为 plain），供超长尾巴补断使用。
  // 关键：补断位置**仍然必须是服务端给出的候选 offset**，绝不按字符长度自己发明断点。
  let lenientCandidates: SentenceCandidate[] = [];
  if (allowed === null) {
    candidates = enumerateGrammarCandidates(text, words, start, end).map((c) => ({
      index: c.index,
      marker: c.marker,
      hard: false,
    }));
  } else {
    // 行尾裸功能词防护：规则引擎在 enumerateGrammarCandidates 里做，服务引擎此前漏了，
    // 直接后果是「could open or / shut them」「valley, wide and / fruitful」这类断裂。
    // 口径与规则分支一致：紧跟标点 → 降级 punct 保留；否则**先丢弃**。
    // 但丢弃必须可回退：若严格口径下本句候选归零，会掉进下面的 c2 强制断行，
    // 产出「不在 spaCy 候选集里的硬切断点」，违背服务引擎「断点必须由语法授权」的前提。
    // 因此候选归零时用放宽口径重收集一次（裸功能词行尾降级 plain，靠 penalty 劣后），
    // 宁可让评分自己把劣位排到最后，也不越权硬切。
    const collect = (lenient: boolean): SentenceCandidate[] => {
      const out: SentenceCandidate[] = [];
      for (let k = start + 1; k < end; k += 1) {
        const hint = allowed.get(words[k].from);
        if (!hint) continue;
        const hard = !!hardOffsets && hardOffsets.has(words[k].from);
        // 硬断点允许「无空格的破折号 / 分号」边界；普通候选仍走空白 + 标点约束
        if (hard ? !isHardBoundary(text, words[k - 1], words[k]) : !isLegalBoundary(text, words[k - 1], words[k])) {
          continue;
        }
        // 原子名词块保护（仅服务引擎有该信息）：块内不得断行，
        // 否则 `Prince of Abyssinia` 会被切成 `... Prince` / `of Abyssinia.`
        if (!hard && isInsideAtom(atoms, words[k].from)) continue;
        // 短语闭包与服务引擎共享：of 左侧不足 OF_MIN_LEFT 词时不作为候选
        if (normalizeWord(words[k].text) === 'of' && k - start < OF_MIN_LEFT) continue;
        // 固定功能词短语不得从内部拆开（as if / so that / rather than ...），两引擎同口径
        if (isInsideFixedPhrase(words, start, k, end)) continue;
        let marker: BreakMarker = hint;
        // 注意：不能因为 marker === 'plain' 就跳过行尾裸功能词检查。
        // dep='chunk'（名词块起点）/ 服务端 plain 锚点都会归到 plain，若一并豁免，
        // 实测会出现 `To every room there was / an open and secret passage` 这类行尾落在 was/had 的断行。
        // 丢弃后仍可被 collect(true) 以 plain 收回，不会导致候选归零。
        if (!hard && marker !== 'punct' && isBadLineEnd(words[k - 1].text)) {
          if (isAfterPunct(text, words[k].from)) {
            marker = 'punct';
          } else if (lenient) {
            marker = 'plain';
          } else {
            continue;
          }
        }
        out.push({ index: k, marker, hard });
      }
      return out;
    };
    candidates = collect(false);
    lenientCandidates = collect(true).filter(
      (c) => !candidates.some((strict) => strict.index === c.index)
    );
    if (candidates.length === 0) candidates = collect(true);
  }

  // c) 句内无语法候选：短句整句一行（不硬切）；长句继续走窗口，由 plain 兜底按 max 断行，
  //    否则无标点名词列表 / 纯谓语长段会整块超 max。
  if (candidates.length === 0 && total <= max * 2) return [];

  // c2) 候选全部不可用（offset 不在词边界 / 不足 min）：保底强制断一次（贴 max 处），
  //     遵循「宁可少断」——只断 1 次让长句成 2 行，不做无差别 plain 铺开（行首实词会误导读者的意群感）。
  //     例外（服务引擎）：只断一次会把 19 词的尾巴整块留下（实测 `and as those on whom the iron gate
  //     had once closed were never suffered` 14 词一行），因此服务引擎跳过 c2 的一次性兜底，
  //     改由下方 claimSegment 的「超长尾巴 plain 兜底」迭代推进，直到每段都不超 max。
  if (candidates.length === 0 && allowed === null) {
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

  // 硬断点（v0.3）：分号 / 冒号 / 破折号之后、逗号后关系代词、句读后的主句谓词，
  // 由服务端标记 hard —— 这些位置必须另起一行，**不参与窗口凑行**。
  // 架构师诊断的核心问题（`of hope; who expect` / `by the morrow, attend`）
  // 就是硬边界被「按词数贴近窗口右界」的评分吞掉、并与后文合并成一行。
  // 仍保留 min 词下限：宁可放弃一个硬断点，也不产出 1 词碎片行。
  const hardIdx: number[] = [];
  if (hardOffsets && hardOffsets.size > 0) {
    for (let c = 0; c < candidates.length; c += 1) {
      const idx = candidates[c].index;
      if (!candidates[c].hard) continue;
      if (idx - start < min || end - idx < min) continue;
      hardIdx.push(idx);
    }
    hardIdx.sort((a, b) => a - b);
  }

  // 吸附（v0.2）：由「按理论断点逐个取最近候选」改为**有界窗口贪心**。
  // 从上一断点 cursor 起，优先在硬窗口 [cursor+min, cursor+max] 内选评分最优候选；
  // 硬窗口内无候选时才放宽右界到 end-min（松弛通道），故 max 成为硬约束，超长行只可能出现在松弛路径。
  // 评分 = 距窗口右界的距离 × 2 + 边界代价（紧跟标点最优，其次 nest > coordinator > plain）。
  const claimed: number[] = [];
  const penalties: number[] = candidates.map((c) =>
    boundaryPenalty(c.marker, isAfterPunct(text, words[c.index].from))
  );

  /**
   * 在一个片段 [from, to) 内做有界窗口贪心：与 v0.2 完全一致，只是把「句末 end」
   * 换成「片段右界 to」—— 硬断点把长句切成若干段，每段独立凑行。
   */
  const claimSegment = (from: number, to: number): void => {
  let cursor = from;
  while (to - cursor > max) {
    const lo = cursor + min;
    const target = cursor + max;
    const hiHard = Math.min(target, to - min);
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
      const hiSlack = Math.min(target + SLACK_WORDS, to - min);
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
        if (idx < lo || idx > to - min) continue;
        const score = Math.abs(idx - target) * 2 + penalties[c];
        if (score < best || (score === best && idx > pick)) {
          best = score;
          pick = idx;
        }
      }
    }
    if (pick < 0) {
      // 尾巴仍然超长且窗口内外都没有严格候选：改用**放宽候选**补断
      // （放宽只针对「行尾裸功能词」这一条，位置仍由服务端 spaCy 授权）。
      // 绝不按字符长度自己发明断点 —— 那正是架构师批评的「固定字符长度凑行」。
      if (allowed !== null && to - cursor > max) {
        let best = -1;
        let bestGap = Number.POSITIVE_INFINITY;
        // 候选池 = 严格候选 + 放宽候选：窗口内一个都没有时，就近取「最近的授权断点」，
        // 包括 spaCy 给出的谓词起点（plain，评分最差，平时不会被选中）。
        const pool = candidates.concat(lenientCandidates);
        for (let c = 0; c < pool.length; c += 1) {
          const idx = pool[c].index;
          if (idx < cursor + min || idx >= to) continue;
          if (isInsideAtom(atoms, words[idx].from)) continue;
          const gap = Math.abs(idx - target);
          if (gap < bestGap || (gap === bestGap && idx > best)) {
            best = idx;
            bestGap = gap;
          }
        }
        if (best > cursor) {
          claimed.push(best);
          cursor = best;
          continue;
        }
      }
      break;
    }
    claimed.push(pick);
    cursor = pick;
  }
  };

  const bounds: number[] = [start, ...hardIdx, end];
  for (let i = 0; i + 1 < bounds.length; i += 1) claimSegment(bounds[i], bounds[i + 1]);

  // 去重 + b) 合并：间距 < min 时只保留更靠后者；硬断点优先保留（不被邻居顶掉）
  const hardSet = new Set<number>(hardIdx);
  const ordered = claimed.concat(hardIdx).sort((a, b) => a - b);
  const merged: number[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const idx = ordered[i];
    if (merged.length === 0) {
      merged.push(idx);
      continue;
    }
    const prev = merged[merged.length - 1];
    if (idx === prev) continue;
    if (idx - prev < min) {
      if (hardSet.has(idx)) merged[merged.length - 1] = idx;
      else if (hardSet.has(prev)) continue;
      else merged[merged.length - 1] = idx;
    } else merged.push(idx);
  }

  // a) 片段完整性：任一侧（句首 / 句末之外）不足 min 的断点直接放弃；硬断点豁免（已在选取时卡过 min）
  const kept: number[] = [];
  for (let i = 0; i < merged.length; i += 1) {
    const idx = merged[i];
    const leftEdge = kept.length > 0 ? kept[kept.length - 1] : start;
    if (idx - leftEdge < min) {
      if (hardSet.has(idx) && idx - leftEdge >= 1) kept.push(idx);
      continue;
    }
    if (end - idx < min && !hardSet.has(idx)) continue;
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

/**
 * 把服务候选规整为「断点起点偏移 → 断点标记」的映射；未传候选时返回 null（走规则引擎的候选枚举）。
 * 标记来自 spaCy 的 dep（经 depToMarker 分档），用于阶段二吸附的语法优先级评分；
 * 对外输出的 VstfBreak.marker 仍由 markerAt 按文本判定，保证两引擎的 marker 契约一致。
 */
function buildCandidateMarkers(
  candidates?: readonly ServiceCandidate[] | null
): ReadonlyMap<number, BreakMarker> | null {
  if (!Array.isArray(candidates)) return null;
  const map = new Map<number, BreakMarker>();
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    const offset = Math.round(Number(cand?.offset));
    if (!Number.isFinite(offset) || offset <= 0) continue;
    if (!map.has(offset)) map.set(offset, depToMarker(cand?.dep));
  }
  return map;
}

/**
 * 抽取服务端标记为硬断点的 offset 集合（`, ; : —` 之后、逗号后关系代词、句读后主干谓词）。
 * 这些位置在阶段二吸附中作为**不可跨越的分段边界**，先用窗口凑行再用窗口把它合并掉。
 */
function buildHardOffsets(
  candidates?: readonly ServiceCandidate[] | null
): ReadonlySet<number> | null {
  if (!Array.isArray(candidates)) return null;
  const set = new Set<number>();
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (!cand?.hard) continue;
    const offset = Math.round(Number(cand.offset));
    if (!Number.isFinite(offset) || offset <= 0) continue;
    set.add(offset);
  }
  return set.size > 0 ? set : null;
}

/**
 * 把服务候选里**带 dep 的**位置抽成「offset → 标记」映射，供层级推导使用。
 * 与 buildCandidateMarkers 的区别：候选只有 offset、没有 dep（如测试桩）时返回 null，
 * 让 deriveLevels 回退到文本判定，避免把「未知 dep」误当成 plain 把层级全压平。
 */
function buildDepMarkers(
  candidates?: readonly ServiceCandidate[] | null
): ReadonlyMap<number, BreakMarker> | null {
  if (!Array.isArray(candidates)) return null;
  const map = new Map<number, BreakMarker>();
  let hasDep = false;
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    const dep = cand?.dep;
    if (typeof dep !== 'string' || dep.length === 0) continue;
    const offset = Math.round(Number(cand?.offset));
    if (!Number.isFinite(offset) || offset <= 0) continue;
    hasDep = true;
    if (!map.has(offset)) map.set(offset, depToMarker(dep));
  }
  return hasDep ? map : null;
}

/**
 * 为一段段落文本规划意群断点。
 * 句子之间也视作天然断点（句末标点保留，断行落在下一句首词之前）。
 * 传入 candidates 时改用服务端（spaCy）候选作为阶段一输入，吸附与兜底逻辑不变。
 */
export function planChunkBreaks(
  text: string,
  settings: ChunkSettings,
  candidates?: readonly ServiceCandidate[] | null,
  atoms?: readonly ServiceAtom[] | null
): ChunkPlan {
  const result: ChunkPlan = { breaks: [], chunkCount: 0, textLength: text ? text.length : 0 };
  if (!text || text.trim().length === 0) return result;

  const { min, max } = normalizeLimits(settings);
  const allowed = buildCandidateMarkers(candidates);
  const hardOffsets = buildHardOffsets(candidates);
  const structured = hasServiceStructure(candidates) ? (candidates as readonly ServiceCandidate[]) : null;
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

    const inner = planSentenceBreaks(
      words,
      text,
      0,
      words.length,
      min,
      max,
      allowed,
      hardOffsets,
      atoms ?? null,
      structured
    );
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
export function deriveLevels(
  text: string,
  breaks: number[],
  hints?: ReadonlyMap<number, BreakMarker> | null
): VstfBreak[] {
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
    // 服务引擎：spaCy 的 dep 比「行首词查表」更懂这一处到底是什么成分。
    // 有 hint 时以 dep 分档为准（nest 抬级 / coordinator 沿用 / prep 见下方连续 PP 策略 / punct 沿用）；
    // hint 为 plain 表示 spaCy 判定该位置不是从句或并列成分，此时不抬级（如关系词作宾语引导）。
    let decided: BreakMarker = marker;
    const hint = hints ? hints.get(offset) : undefined;
    if (marker !== 'sentence' && hint === 'trunk') {
      // 主干锚点：主句核心谓词自己领起一行，层级回到主干 0。
      // 长难句（`Ye who ... by the morrow, attend to the history ...`）若把谓词埋在
      // 从句尾巴上、还沿用 L3 缩进，读者会完全找不到主干。
      depth = 0;
      out.push({ offset, level: 0, marker: 'trunk' });
      prevMarker = 'trunk';
      lineStart = offset;
      continue;
    }
    if (marker !== 'sentence' && hint) {
      // 只采信 dep 能给出**更强**结论的两档：从句类（nest）与并列类（coordinator）。
      // prep / punct / plain 一律沿用文本判定 —— 否则 `in whose dominions` 会被 dep=prep 降档，
      // 丢掉「介词 + 关系代词 = 关系从句」的层级信号（实测会让后续 PP 误判成连续 PP 链而多抬一级）。
      if (hint === 'nest' || hint === 'coordinator') decided = hint;
    }

    if (marker === 'sentence') {
      depth = 0;
      out.push({ offset, level: 0, marker });
    } else {
      if (decided === 'nest') depth = Math.min(depth + 1, VSTF_MAX_LEVEL);
      else if (decided === 'prep' && prevMarker === 'prep') depth = Math.min(depth + 1, VSTF_MAX_LEVEL);
      // 介词层级策略（v0.2 定稿）：
      //   - 单个介词（前一断点非 prep）：不抬级，避免功能词虚高；
      //   - 连续 PP 链（前一断点同为 prep，如 `in the room | on the second floor | of the building`）：
      //     抬一级，保留真实的修饰递进层次。
      out.push({ offset, level: Math.min(depth, VSTF_MAX_LEVEL), marker: decided });
    }
    prevMarker = decided;
    lineStart = offset;
  }
  return out;
}

/**
 * v2 权威层级：直接采信服务端 `level`（token 到 ROOT 路径上的真实嵌套深度，可升可降）。
 * 与 deriveLevels 的「单调栈深」根本不同：从句结束后层级必须回落，主干锚点回到 0。
 * 句间断点仍归零；未落在候选上的断点（防御路径）沿用上一行层级。
 */
export function deriveServiceLevels(
  text: string,
  breaks: number[],
  candidates: readonly ServiceCandidate[]
): VstfBreak[] {
  const byOffset = new Map<number, ServiceCandidate>();
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    const off = Math.round(Number(c?.offset));
    if (!Number.isFinite(off) || off <= 0 || byOffset.has(off)) continue;
    byOffset.set(off, c);
  }
  const out: VstfBreak[] = [];
  const v3 = hasServiceV3(candidates);
  let prevLevel = 0;
  let lineStart = 0;
  const sorted = breaks.slice().sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const offset = sorted[i];
    if (offset <= 0 || offset >= text.length) continue;
    const c = byOffset.get(offset);
    let level = prevLevel;
    let marker: BreakMarker = 'plain';
    let type: 'sense' | 'layout' = 'layout';
    if (markerAt(text, offset, lineStart) === 'sentence') {
      level = 0;
      marker = 'sentence';
      type = 'sense'; // 句界是真实语义边界，回落主干合理
    } else if (c) {
      const raw = Number(c.level);
      const authoritative = Number.isFinite(raw) ? Math.max(0, Math.min(VSTF_MAX_LEVEL, Math.round(raw))) : prevLevel;
      const score = typeof c.score === 'number' ? c.score : (Number(c.strength) || 0) / 4;
      const role = v3 ? (typeof c.levelRole === 'string' ? c.levelRole : 'inherit') : (c.root === true ? 'trunk' : 'clause');
      // v3 两级断点：sense 用服务端权威层级；layout（版式补断）一律继承上一行，
      // 不再让 pp / coord / punct / plain 的版式断点抬升缩进、污染阶梯。
      // 主干锚点（trunk）是结构决定：无论 score 多低都必须回落 0、必须是语义断点。
      // 否则 `..., decided to postpone` 这类 ROOT 谓语（score≈0.39 < 0.45）会被当版式补断，
      // 继承上一行 L2 让主干缩进错乱。
      const isSense = !v3 || role === 'trunk' || (role !== 'inherit' && score >= runtimeServiceConfig.senseThreshold);
      level = v3 && !isSense ? prevLevel : authoritative;
      type = isSense ? 'sense' : 'layout';
      marker = c.root === true ? 'trunk' : depToMarker(c.dep);
    }
    out.push({ offset, level, marker, ...(v3 ? { type } : {}) });
    prevLevel = level;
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
  candidates?: readonly ServiceCandidate[] | null,
  atoms?: readonly ServiceAtom[] | null
): VstfPlan {
  const engine: 'rule' | 'service' = Array.isArray(candidates) ? 'service' : 'rule';
  const plan = planChunkBreaks(text, settings, candidates, atoms);
  const breaks = hasServiceStructure(candidates) && candidates
    ? deriveServiceLevels(text, plan.breaks, candidates)
    : deriveLevels(text, plan.breaks, buildDepMarkers(candidates));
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
 * 职责边界（v2 修订）：服务端提供**结构化的句法成分**（span / kind / strength / 权威 level），
 * 仍不做词数窗口与断行决策；但候选拿到后不再塞进规则引擎的窗口吸附，而是由本模块
 * 的 planStructuredBreaks 做「成分完整优先」切块、deriveServiceLevels 采信权威层级。
 * 这正是 2026-12-30 架构审查的修复点：v1 让 spaCy 只决定「哪里允许断」、6 词窗口
 * 决定「断在哪里」，服务模式相对规则引擎没有精度增益。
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

  /** 上次落地规划缓存时使用的 /config 参数指纹；参数热更新后需使旧缓存失效。 */
  private configStamp = '';

  /** 配置热更新后清空规划缓存，避免沿用旧阈值算出的断点。 */
  private applyConfigStamp(): void {
    const stamp = `${runtimeServiceConfig.senseThreshold}|${runtimeServiceConfig.layoutTargetWords}`;
    if (stamp !== this.configStamp) {
      this.configStamp = stamp;
      this.clearCache();
    }
  }

  /** layoutTargetWords 作为版式节奏上界：客户端滑块可更紧，服务配置只收紧不放宽。 */
  private effectiveSettings(settings: ChunkSettings): ChunkSettings {
    return {
      ...settings,
      maxWordsPerChunk: Math.max(1, Math.min(settings.maxWordsPerChunk, runtimeServiceConfig.layoutTargetWords)),
    };
  }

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
      if (ok && res && typeof res.json === 'function') {
        try {
          const info = (await res.json()) as Record<string, unknown>;
          applyServiceParams(info);
        } catch {
          // /health 元数据解析失败不影响探活结论
        }
      }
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
    this.applyConfigStamp();

    let filled = 0;
    let failed = 0;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const text = pending[cursor];
        cursor += 1;
        try {
          const { candidates, atoms } = await this.requestCandidates(text);
          this.remember(text, settings, planVstfLines(text, this.effectiveSettings(settings), candidates, atoms).breaks);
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
    // 先消费 /health 的 /config 参数（TTL 内零成本），再按参数指纹使旧规划缓存失效，
    // 保证 /config 热更新不会被缓存命中挡住；服务不可用时仍保留缓存命中降级能力。
    await this.probe();
    this.applyConfigStamp();
    const hit = this.cache.get(cacheKeyOf(text, settings));
    if (hit) return hit.slice();
    if (!(await this.probe())) throw new Error('vstf service not ready');
    const { candidates, atoms, meta } = await this.requestCandidates(text);
    if (meta && typeof meta === 'object') applyServiceParams(meta as Record<string, unknown>);
    this.applyConfigStamp();
    const effective = this.effectiveSettings(settings);
    const breaks = planVstfLines(text, effective, candidates, atoms).breaks;
    this.remember(text, settings, breaks);
    return breaks.slice();
  }

  /** 清空规划缓存（设置变更 / 手动重排前调用；探活缓存不受影响）。 */
  clearCache(): void {
    this.cache.clear();
  }

  /** 请求 `POST /candidates`：取语法边界候选 + 原子名词块 + v3 契约状态。 */
  private async requestCandidates(
    text: string
  ): Promise<{ candidates: ServiceCandidate[]; atoms: ServiceAtom[]; meta: Record<string, unknown> | null }> {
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
      const data = (await res.json()) as { candidates?: unknown; atoms?: unknown; meta?: unknown };
      const meta = data?.meta && typeof data.meta === 'object' ? data.meta as Record<string, unknown> : null;
      return { candidates: normalizeCandidates(data?.candidates), atoms: normalizeAtoms(data?.atoms), meta };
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

/** v3：/health 与 /candidates meta 的只读状态快照，供诊断与断言消费。 */
export interface VstfServiceInfo {
  contract?: string;
  configVersion?: string;
  model?: string;
  spacyVersion?: string;
  maxLevel?: number;
  candidateCount?: number;
  sentenceCount?: number;
  senseThreshold?: number;
  layoutTargetWords?: number;
}
let serviceInfo: VstfServiceInfo = {};
/** 只读服务状态（契约版本、模型、配置版本、最近一次候选数）。 */
export function getVstfServiceInfo(): VstfServiceInfo {
  return { ...serviceInfo };
}
/** 测试隔离用：清空探活与状态快照。 */
export function resetVstfServiceInfo(): void {
  serviceInfo = {};
  runtimeServiceConfig.senseThreshold = DEFAULT_SERVICE_SENSE_THRESHOLD;
  runtimeServiceConfig.layoutTargetWords = DEFAULT_LAYOUT_TARGET_WORDS;
}

/**
 * 消费 /health 或 /candidates meta：写入只读状态快照，并把 /config 的
 * senseThreshold / layoutTargetWords 接通到运行态规划参数。
 */
function applyServiceParams(m: Record<string, unknown>): void {
  serviceInfo = {
    ...serviceInfo,
    ...(typeof m.contract === 'string' ? { contract: m.contract } : {}),
    ...(typeof m.configVersion === 'string' ? { configVersion: m.configVersion } : {}),
    ...(typeof m.model === 'string' ? { model: m.model } : {}),
    ...(typeof m.spacy_version === 'string' ? { spacyVersion: m.spacy_version } : {}),
    ...(typeof m.maxLevel === 'number' ? { maxLevel: m.maxLevel } : {}),
    ...(typeof m.candidateCount === 'number' ? { candidateCount: m.candidateCount } : {}),
    ...(typeof m.sentenceCount === 'number' ? { sentenceCount: m.sentenceCount } : {}),
    ...(typeof m.senseThreshold === 'number' ? { senseThreshold: m.senseThreshold } : {}),
    ...(typeof m.layoutTargetWords === 'number' ? { layoutTargetWords: m.layoutTargetWords } : {}),
  };
  if (typeof m.senseThreshold === 'number' && Number.isFinite(m.senseThreshold)) {
    runtimeServiceConfig.senseThreshold = Math.max(0, Math.min(1, m.senseThreshold));
  }
  if (typeof m.layoutTargetWords === 'number' && Number.isFinite(m.layoutTargetWords)) {
    runtimeServiceConfig.layoutTargetWords = Math.max(2, Math.min(20, Math.round(m.layoutTargetWords)));
  }
}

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
  // 参数指纹入键：/config 热更新后不会误命中旧阈值算出的断点。
  return `${min}:${max}\u0000${runtimeServiceConfig.senseThreshold}:${runtimeServiceConfig.layoutTargetWords}\u0000${text}`;
}

/** 原子名词块规整：只接受正长度区间，非法项丢弃。 */
function normalizeAtoms(raw: unknown): ServiceAtom[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceAtom[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as { start?: unknown; end?: unknown };
    const start = Number(item?.start);
    const end = Number(item?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    out.push({ start: Math.round(start), end: Math.round(end) });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

/** 取出候选数组并做防御性规整（非法项丢弃，level 裁剪到 [0, VSTF_MAX_LEVEL]）。 */
function normalizeCandidates(raw: unknown): ServiceCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: ServiceCandidate[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as {
      offset?: unknown;
      level?: unknown;
      dep?: unknown;
      token?: unknown;
      hard?: unknown;
      root?: unknown;
      span?: unknown;
      kind?: unknown;
      strength?: unknown;
      score?: unknown;
      constituent?: unknown;
      spanWords?: unknown;
      levelRole?: unknown;
      leftBad?: unknown;
    };
    const offset = Number(item?.offset);
    if (!Number.isFinite(offset) || offset <= 0) continue;
    const levelRaw = Number(item?.level);
    const level = Number.isFinite(levelRaw)
      ? Math.max(0, Math.min(VSTF_MAX_LEVEL, Math.round(levelRaw)))
      : 0;
    const spanRaw = Array.isArray(item?.span) ? (item.span as unknown[]) : null;
    const spanStart = spanRaw ? Number(spanRaw[0]) : NaN;
    const spanEnd = spanRaw ? Number(spanRaw[1]) : NaN;
    const span: [number, number] | undefined =
      spanRaw && Number.isFinite(spanStart) && Number.isFinite(spanEnd) && spanEnd > spanStart
        ? [Math.round(spanStart), Math.round(spanEnd)]
        : undefined;
    // 注意：不能用 Number(item?.strength) —— null 会变成 0，把 v1 契约误判成 v2。
    const strengthRaw = typeof item?.strength === 'number' ? item.strength : NaN;
    const scoreRaw = typeof item?.score === 'number' ? item.score : NaN;
    const consRaw = Array.isArray(item?.constituent) ? item.constituent as unknown[] : null;
    const consStart = consRaw ? Number(consRaw[0]) : NaN;
    const consEnd = consRaw ? Number(consRaw[1]) : NaN;
    const constituent: [number, number] | undefined =
      consRaw && Number.isFinite(consStart) && Number.isFinite(consEnd) && consEnd > consStart
        ? [Math.round(consStart), Math.round(consEnd)]
        : undefined;
    const wordsRaw = Number(item?.spanWords);
    out.push({
      offset: Math.round(offset),
      level,
      dep: typeof item?.dep === 'string' ? item.dep : '',
      token: typeof item?.token === 'string' ? item.token : '',
      hard: item?.hard === true,
      root: item?.root === true,
      ...(span ? { span } : {}),
      ...(typeof item?.kind === 'string' ? { kind: item.kind } : {}),
      ...(Number.isFinite(strengthRaw) ? { strength: strengthRaw } : {}),
      ...(Number.isFinite(scoreRaw) ? { score: scoreRaw } : {}),
      ...(constituent ? { constituent } : {}),
      ...(Number.isFinite(wordsRaw) && wordsRaw >= 0 ? { spanWords: Math.round(wordsRaw) } : {}),
      ...(typeof item?.levelRole === 'string' ? { levelRole: item.levelRole } : {}),
      // S19 修复：leftBad 必须透传。此前 normalizeCandidates 把 S18 的 leftBad
      // 丢掉了 —— 线上运行时永远拿不到服务端依存判断，悄悄回落到客户端词表
      // isBadLineEnd（两端判据分歧，如 it 在服务端是 expl 不可收尾、词表却没有它）。
      ...(item?.leftBad === true || item?.leftBad === false ? { leftBad: item.leftBad } : {}),
    });
  }
  out.sort((a, b) => a.offset - b.offset);
  return out;
}
