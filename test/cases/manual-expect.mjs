/**
 * 人工手写的快照期望值（R4）—— 单一事实来源，**不是**实现输出的回填。
 *
 * 口径（VSTF SPEC，min=2 / max=6）：
 *   1) 理论断点：从头开始，剩余词数 > max 时，在 [i+min, min(i+max, end-min)] 内取最大的合法词边界；
 *   2) 吸附：每个理论断点吸到最近的语法候选（并列连词 / 从属连词 / 关系代词 / 介词 / 标点后），等距取更靠后者；
 *   3) 合并：相邻断点间距 < min 时只保留更靠后者；任一侧不足 min 的断点放弃；
 *   4) 层级：句首重置 0；行首为从属连词 / 关系代词 / 介词 → 入栈 +1（封顶 3，marker=nest）；
 *      行首为并列连词 → 层级同前且不入栈（marker=coordinator）；行首紧跟标点 → 同前（marker=punct）；
 *      其它 → 同前（marker=plain）。
 *
 * 本文件每一条都是按上述 4 步在纸上逐词推出来的，未运行 planVstfLines 取数；
 * 若实现与这里的值不一致，说明实现漂移，快照测试必须 FAIL（而不是把实现输出当期望）。
 *
 * 字段：levels = 各断点层级；markers = 各断点标记；forced = marker=plain 的断点 offset（此处 19/20 词句无强制断点，均空）。
 */

/** 三级嵌套组 T1~T10：19~20 词，理论断点落在第 6/12/17（或 6/12/18）词边界，三处行首均为介词 → 层级 1/2/3。 */
const NEST3 = { levels: '1,2,3', markers: 'nest,nest,nest', forced: '' };

export const MANUAL_EXPECT = {
  // T1: 19 词，断在第 6(of)/12(during)/17(with) 词 → 1,2,3
  T1: { ...NEST3 },
  // T2: 19 词，of(6) / during(12) / without(17)
  T2: { ...NEST3 },
  // T3: 20 词，during(6) / before(12) / with(18)
  T3: { ...NEST3 },
  // T4: 19 词，of(6) / among(12) / without(17)
  T4: { ...NEST3 },
  // T5: 20 词，from(6) / after(12) / under(18)
  T5: { ...NEST3 },
  // T6: 19 词，about(6) / during(12) / within(17)
  T6: { ...NEST3 },
  // T7: 20 词，on(6) / while(12) / despite(18)
  T7: { ...NEST3 },
  // T8: 19 词，during(6) / before(12) / without(17)
  T8: { ...NEST3 },
  // T9: 20 词，from(6) / after(12) / under(18)
  T9: { ...NEST3 },
  // T10: 19 词，about(6) / during(12) / without(17)
  T10: { ...NEST3 },

  // M1: 20 词，during(6) 入栈 → 1；but(12) 并列不入栈 → 1；without(18) 入栈 → 2
  M1: { levels: '1,1,2', markers: 'nest,coordinator,nest', forced: '' },
  // M2: 13 词，理论断点 [6,11]：before(6) 入栈 → 1；and(11) 并列 → 1
  M2: { levels: '1,1', markers: 'nest,coordinator', forced: '' },
  // M3: 14 词，理论断点 [6,12]：6=during 入栈 → 1；12 处 "hit" 非候选，吸附到 11(that) 入栈 → 2；句末剩 3 词合法
  M3: { levels: '1,2', markers: 'nest,nest', forced: '' },
  // M4: 15 词，理论断点 [6,12]：6=after 入栈 → 1；12=without 入栈 → 2
  M4: { levels: '1,2', markers: 'nest,nest', forced: '' },
};

/** 人工手写条目的 id 列表（供测试断言覆盖数 ≥10）。 */
export const MANUAL_IDS = Object.keys(MANUAL_EXPECT);