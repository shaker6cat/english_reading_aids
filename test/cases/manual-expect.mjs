/**
 * 人工手写的快照期望值（R4）—— 单一事实来源，**不是**实现输出的回填。
 *
 * 口径（VSTF SPEC，min=2 / max=6）：
 *   1) 理论断点：从头开始，剩余词数 > max 时，在 [i+min, min(i+max, end-min)] 内取最大的合法词边界；
 *   2) 吸附：每个理论断点吸到最近的语法候选（并列连词 / 从属连词 / 关系代词 / 介词 / 标点后），等距取更靠后者；
 *   3) 合并：相邻断点间距 < min 时只保留更靠后者；任一侧不足 min 的断点放弃；
 *   4) 层级（v0.2 第四方案）：句首重置 0；行首为从属连词 / 关系代词 → 入栈 +1（封顶 3，marker=nest）；
 *      行首为介词（marker=prep）→ 单个介词沿用上一行，若上一个断点也是 prep（连续 PP 链）则 +1（封顶 3）；
 *      行首为并列连词 → 层级同前且不入栈（marker=coordinator）；行首紧跟标点 → 同前（marker=punct）；
 *      其它 → 同前（marker=plain）。
 *
 * 本文件每一条都是按上述 4 步在纸上逐词推出来的，未运行 planVstfLines 取数；
 * 若实现与这里的值不一致，说明实现漂移，快照测试必须 FAIL（而不是把实现输出当期望）。
 *
 * 字段：levels = 各断点层级；markers = 各断点标记；forced = marker=plain 的断点 offset（此处 19/20 词句无强制断点，均空）。
 */

/**
 * 连续介词短语组 T1~T10 / M1~M4（v0.2 第四方案口径）。
 * 断点行首多为介词：单个介词沿用上一行（0），连续 PP 链上第二个起逐级 +1；从句类词（nest）仍 +1。
 */

export const MANUAL_EXPECT = {
  // T1: of(6,prep,首个) → 0；during(12,prep,前接 prep) → 1；with(17,prep,前接 prep) → 2
  T1: { levels: '0,1,2', markers: 'prep,prep,prep', forced: '' },
  // T2: of(6) / during(12) / without(17)，同为连续 PP 链 → 0,1,2
  T2: { levels: '0,1,2', markers: 'prep,prep,prep', forced: '' },
  // T3: during(6,prep,首个) → 0；before(12,nest) → 1；with(18,prep,前接 nest) → 沿用 1
  T3: { levels: '0,1,1', markers: 'prep,nest,prep', forced: '' },
  // T4: of(6) / among(12) / without(17)，连续 PP 链 → 0,1,2
  T4: { levels: '0,1,2', markers: 'prep,prep,prep', forced: '' },
  // T5: from(6,prep,首个) → 0；after(12,nest) → 1；under(18,prep,前接 nest) → 沿用 1
  T5: { levels: '0,1,1', markers: 'prep,nest,prep', forced: '' },
  // T6: about(6) / during(12) / within(17)，连续 PP 链 → 0,1,2
  T6: { levels: '0,1,2', markers: 'prep,prep,prep', forced: '' },
  // T7: on(6,prep,首个) → 0；while(12,nest) → 1；despite(18,prep,前接 nest) → 沿用 1
  T7: { levels: '0,1,1', markers: 'prep,nest,prep', forced: '' },
  // T8: during(6,prep,首个) → 0；before(12,nest) → 1；without(17,prep,前接 nest) → 沿用 1
  T8: { levels: '0,1,1', markers: 'prep,nest,prep', forced: '' },
  // T9: from(6,prep,首个) → 0；after(12,nest) → 1；under(18,prep,前接 nest) → 沿用 1
  T9: { levels: '0,1,1', markers: 'prep,nest,prep', forced: '' },
  // T10: about(6) / during(12) / without(17)，连续 PP 链 → 0,1,2
  T10: { levels: '0,1,2', markers: 'prep,prep,prep', forced: '' },

  // M1: during(6,prep,首个) → 0；but(12,coordinator) → 沿用 0；without(18,prep,前接 coordinator) → 沿用 0
  M1: { levels: '0,0,0', markers: 'prep,coordinator,prep', forced: '' },
  // M2: before(6,nest) → 1；and(11,coordinator) → 沿用 1
  M2: { levels: '1,1', markers: 'nest,coordinator', forced: '' },
  // M3: during(6,prep,首个) → 0；12 处 "hit" 非候选，吸附到 that(11,nest) → 1
  M3: { levels: '0,1', markers: 'prep,nest', forced: '' },
  // M4: after(6,nest) → 1；without(12,prep,前接 nest) → 沿用 1
  M4: { levels: '1,1', markers: 'nest,prep', forced: '' },
};

/** 人工手写条目的 id 列表（供测试断言覆盖数 ≥10）。 */
export const MANUAL_IDS = Object.keys(MANUAL_EXPECT);