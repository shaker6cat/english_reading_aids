// 数据契约（IR）与配置类型。
// 规格来源：技术报告 §3（数据契约）、§5.7（配置默认值）、§6.3（预设）。
// 本文件只包含类型与默认值常量，不依赖 obsidian 包，可在 Node 中直接单测。

/** 词性类别；`other` 表示不参与着色（虚词、句首降级等）。 */
export type Pos = 'noun' | 'verb' | 'adj' | 'adv' | 'prep' | 'conj' | 'pron' | 'det' | 'other';

/** 意群类型。 */
export type ChunkKind = 'np' | 'vp' | 'pp' | 'clause';

/** 文档 offset 区间 + 纯 class 名（不含内联 style）。 */
export type Span = { from: number; to: number; cls: string[] };

/** 单个词元，offset 均为纯文本坐标系。 */
export interface Token {
  from: number;
  to: number;
  text: string;
  pos: Pos;
  sentenceId: number;
}

/** 句子区间及其词元索引。 */
export interface Sentence {
  id: number;
  from: number;
  to: number;
  tokenIds: number[];
}

/** 意群区间及其词元索引。 */
export interface Chunk {
  from: number;
  to: number;
  kind: ChunkKind;
  tokenIds: number[];
}

/** 块级分析结果，以 hash(纯文本) 为缓存键（LRU 容量 200）。 */
export interface BlockAnalysis {
  hash: string;
  tokens: Token[];
  sentences: Sentence[];
  chunks: Chunk[];
}

/** 渲染计划：inline 已完成通道裁决与区间合并（有序、无重叠）。 */
export interface RenderPlan {
  inline: Span[];
  /** 文档 offset，仅 Reading View 消费。 */
  breaks: number[];
  /** 焦点块选择器结果。 */
  focusBlocks: string[];
  dim: boolean;
}

/** 预设名称（§6.3：仅 scan / decode / flow / custom）。 */
export type PresetName = 'scan' | 'decode' | 'flow' | 'custom';

/** 仿生阅读的加粗呈现通道。 */
export type BionicMode = 'weight' | 'color';

/** F1 着色作用域。 */
export type PosScope = 'content' | 'all';

/** 五个效果的开关集合。 */
export interface FeatureToggles {
  bionic: boolean;
  focus: boolean;
  beeline: boolean;
  pos: boolean;
  chunk: boolean;
}

/** F5 仿生阅读参数。 */
export interface BionicSettings {
  /** 前缀占比，k = ceil(len * ratio)；仅对字母数 > minWordLength 的词生效。 */
  ratio: number;
  mode: BionicMode;
  /** 前缀长度上限。 */
  maxPrefix: number;
  /** 短词整词加粗阈值：字母数 ≤ 该值的词整词加粗、不做分割；0 表示不启用整词加粗。 */
  minWordLength: number;
}

/** F2 Beeline 色标：块内按词序在色相通道上线性插值，形成「从暖到冷」的进度引导。 */
export interface BeelineSettings {
  /** 起点色相（度，0–360），块内第一个词取此值。 */
  hueStart: number;
  /** 终点色相（度，0–360），块内最后一个词取此值。 */
  hueEnd: number;
  /** 饱和度（百分比，0–100）。 */
  saturation: number;
  /** 亮度（百分比，0–100）。 */
  lightness: number;
  /** true：句子边界复位到起点色相；false：跨句继续推进。 */
  resetPerSentence: boolean;
  /** 旧版首尾色标，仅用于兼容既有 data.json 与 §5.2 CSS 变量，不参与渲染。 */
  colorA: string;
  colorB: string;
}

/** F1 四类实词的独立开关：任意一类关闭后该类词不再生成 span。 */
export interface PosClassToggles {
  noun: boolean;
  verb: boolean;
  adj: boolean;
  adv: boolean;
}

/** F1 词性高亮参数。 */
export interface PosSettings {
  scope: PosScope;
  colorize: boolean;
  /** 四类实词是否单独着色（§5.1 只对实词着色，此处再按类细分）。 */
  classes: PosClassToggles;
  /** 是否标注功能词（冠词 / 介词 / 连词 / 代词 / 助动词），默认关闭以保持阅读干净。 */
  markFunctionWords: boolean;
}

/** F3 意群断句参数（只保留真正影响切块结果的词数窗口；行距由 styles.css 决定）。 */
export interface ChunkSettings {
  maxWordsPerChunk: number;
  minWordsPerChunk: number;
}

/** F4 专注遮罩参数。 */
export interface FocusSettings {
  dimLevel: number;
  progressive: boolean;
  disableInEditor: boolean;
}

/** 插件完整设置，持久化于 data.json，字段与默认值见 §5.7。 */
export interface PluginSettings {
  preset: PresetName;
  features: FeatureToggles;
  bionic: BionicSettings;
  beeline: BeelineSettings;
  pos: PosSettings;
  chunk: ChunkSettings;
  focus: FocusSettings;
  editorSupport: boolean;
}

/** §5.7 规定的默认配置。 */
export const DEFAULT_SETTINGS: PluginSettings = {
  preset: 'scan',
  features: { bionic: true, focus: true, beeline: false, pos: false, chunk: false },
  bionic: { ratio: 0.42, mode: 'weight', maxPrefix: 5, minWordLength: 3 },
  beeline: {
    hueStart: 35,
    hueEnd: 210,
    saturation: 65,
    lightness: 45,
    resetPerSentence: false,
    colorA: '#1a1a1a',
    colorB: '#8fa6c4',
  },
  pos: {
    scope: 'content',
    colorize: true,
    classes: { noun: true, verb: true, adj: true, adv: true },
    markFunctionWords: false,
  },
  chunk: { maxWordsPerChunk: 6, minWordsPerChunk: 2 },
  focus: { dimLevel: 0.3, progressive: false, disableInEditor: true },
  editorSupport: false,
};

/** BlockAnalysis 缓存容量（§3：LRU 200 块）。 */
export const BLOCK_CACHE_CAPACITY = 200;

/** 返回一份全新的默认设置，避免调用方共享同一嵌套对象。 */
export function createDefaultSettings(): PluginSettings {
  return {
    preset: DEFAULT_SETTINGS.preset,
    features: { ...DEFAULT_SETTINGS.features },
    bionic: { ...DEFAULT_SETTINGS.bionic },
    beeline: { ...DEFAULT_SETTINGS.beeline },
    pos: {
      scope: DEFAULT_SETTINGS.pos.scope,
      colorize: DEFAULT_SETTINGS.pos.colorize,
      classes: { ...DEFAULT_SETTINGS.pos.classes },
      markFunctionWords: DEFAULT_SETTINGS.pos.markFunctionWords,
    },
    chunk: { ...DEFAULT_SETTINGS.chunk },
    focus: { ...DEFAULT_SETTINGS.focus },
    editorSupport: DEFAULT_SETTINGS.editorSupport,
  };
}
