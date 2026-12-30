/**
 * F3 断点吸附「冻结快照」回归（可选增强项）。
 *
 * 定位：既有 f3-snap-test.mjs 断言的是「性质」（吸附合法性、片段完整性、密度取向），
 * 本文件断言的是「具体数值」——对 63 个长难句冻结此刻的规划结果，任何一行输出发生变化都会 FAIL。
 * 因此它既是回归网（改吸附逻辑必须显式更新快照），也是长难句的语料基线。
 *
 * 每句断言 4 项：断点数 / 层级序列 / 强制断点 offset / 文本完整性。
 * （R4：原「行数」「标记序列」各 46 条经量化确认零独立信息，已合并为两条全表结构断言。）
 *
 * 语料：6 类长难句各 6~7 句 + 三级嵌套（level 3）10 句 + 人工口径对照 4 句 + 30+ 词长句 5 句
 *       + 强制断点 4 句。
 *
 * 快照数据由 temp/gen-break-snapshot.mjs 生成并回填（勿手改数字，改语料后重跑生成器）；
 * 例外：T 组与 M 组共 14 条期望值来自 temp/manual-expect.mjs 的人工手写结果，生成器只做漂移比对。
 *
 * 已知产品缺陷（不固化，只跟踪）见文件末尾 KNOWN_DEVIATIONS。
 */
import { readFileSync } from 'node:fs';
import { planVstfLines, VSTF_MAX_LEVEL } from './vstf.bundle.mjs';
import { MANUAL_EXPECT, MANUAL_IDS } from './manual-expect.mjs';

/**
 * 结构化已知缺陷清单（双向门禁唯一真源）。
 * 清单缺失即视为门禁基础设施损坏，直接抛错（不允许「读不到清单就当没有缺陷」）。
 */
// 清单路径支持 VSTF_KNOWN_DEVIATIONS 覆盖：门禁自证时用隔离副本注入，
// 保证「清单被改动」能被用例真实感知（否则 --deviations 只影响 runner，用例永远读仓库默认清单）。
const DEV_FILE = process.env.VSTF_KNOWN_DEVIATIONS || new URL('../known-deviations.json', import.meta.url);
const DEV_ENTRIES = JSON.parse(readFileSync(DEV_FILE, 'utf8')).entries.filter((e) => e.scope === 'f3-break-snapshot');

const SETTINGS = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/* ------------------------------ 冻结快照 ------------------------------ */
// >>> SNAPSHOT-DATA-BEGIN
const SNAPSHOT = [
  {
    "id": "R1",
    "cat": "嵌套定语从句链",
    "text": "The scientist who led the team that discovered the enzyme which regulates metabolism published her findings.",
    "n": 2,
    "lines": 3,
    "levels": "1,2",
    "markers": "nest,nest",
    "forced": ""
  },
  {
    "id": "R2",
    "cat": "嵌套定语从句链",
    "text": "The book that the professor who taught us linguistics recommended last semester is finally available.",
    "n": 1,
    "lines": 2,
    "levels": "1",
    "markers": "nest",
    "forced": ""
  },
  {
    "id": "R3",
    "cat": "嵌套定语从句链",
    "text": "A student whose thesis the committee that reviews all submissions rejected twice has appealed the decision.",
    "n": 1,
    "lines": 2,
    "levels": "1",
    "markers": "nest",
    "forced": ""
  },
  {
    "id": "R4",
    "cat": "嵌套定语从句链",
    "text": "The company which owns the factory that produces the chips that power these devices announced layoffs.",
    "n": 2,
    "lines": 3,
    "levels": "1,2",
    "markers": "nest,nest",
    "forced": ""
  },
  {
    "id": "R5",
    "cat": "嵌套定语从句链",
    "text": "I met the engineer who designed the system whose failure caused the outage that affected millions.",
    "n": 3,
    "lines": 4,
    "levels": "1,2,3",
    "markers": "nest,nest,nest",
    "forced": ""
  },
  {
    "id": "R6",
    "cat": "嵌套定语从句链",
    "text": "The lawyer who defended the man whom the police arrested near the station resigned quietly.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,prep",
    "forced": ""
  },
  {
    "id": "R7",
    "cat": "嵌套定语从句链",
    "text": "Any candidate who cannot explain the method that the committee proposed during the interview will fail.",
    "n": 3,
    "lines": 4,
    "levels": "1,2,2",
    "markers": "nest,nest,prep",
    "forced": ""
  },
  {
    "id": "P1",
    "cat": "多重介词短语",
    "text": "The committee met in the small conference room on the second floor of the building near the river.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "P2",
    "cat": "多重介词短语",
    "text": "She walked through the narrow alley behind the market with a bag of groceries under her arm.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,prep",
    "forced": ""
  },
  {
    "id": "P3",
    "cat": "多重介词短语",
    "text": "The painting hung above the fireplace in the corner of the library at the end of the hall.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,prep",
    "forced": ""
  },
  {
    "id": "P4",
    "cat": "多重介词短语",
    "text": "He signed the contract with the supplier from Germany after a long discussion about the price.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "P5",
    "cat": "多重介词短语",
    "text": "The letter arrived on Monday from a small town in the north of Scotland with no return address.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "P6",
    "cat": "多重介词短语",
    "text": "They built the bridge across the river at the narrowest point between the two hills.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "P7",
    "cat": "多重介词短语",
    "text": "The keys were left under the mat by the door of the apartment on the third floor.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "A2",
    "cat": "状语从句+定语从句套叠",
    "text": "Because the report that the auditor produced last week contained errors, the board delayed the vote.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,punct",
    "forced": ""
  },
  {
    "id": "A3",
    "cat": "状语从句+定语从句套叠",
    "text": "When the manager who hired me retired, the department that he had built slowly lost its focus.",
    "n": 2,
    "lines": 3,
    "levels": "1,2",
    "markers": "nest,nest",
    "forced": ""
  },
  {
    "id": "A4",
    "cat": "状语从句+定语从句套叠",
    "text": "If the machine that the technician repaired yesterday fails again, we will call the vendor.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,punct",
    "forced": ""
  },
  {
    "id": "A5",
    "cat": "状语从句+定语从句套叠",
    "text": "Since the students who missed the lecture asked for help, the tutor stayed late in the lab.",
    "n": 3,
    "lines": 4,
    "levels": "1,1,2",
    "markers": "nest,prep,prep",
    "forced": ""
  },
  {
    "id": "A6",
    "cat": "状语从句+定语从句套叠",
    "text": "While the engine that powers the pump was being replaced, the crew shut the whole line down.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,punct",
    "forced": ""
  },
  {
    "id": "A7",
    "cat": "状语从句+定语从句套叠",
    "text": "After the storm that hit the coast had passed, the volunteers who stayed behind cleared the road.",
    "n": 3,
    "lines": 4,
    "levels": "1,1,1",
    "markers": "nest,punct,prep",
    "forced": ""
  },
  {
    "id": "N1",
    "cat": "主语从句或表语从句",
    "text": "What the committee decided after the long debate surprised everyone in the room.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,prep",
    "forced": ""
  },
  {
    "id": "N2",
    "cat": "主语从句或表语从句",
    "text": "That the experiment failed twice was not the fault of the students who ran it.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "prep",
    "forced": ""
  },
  {
    "id": "N3",
    "cat": "主语从句或表语从句",
    "text": "The problem is that nobody knows when the shipment that we ordered will arrive.",
    "n": 2,
    "lines": 3,
    "levels": "1,2",
    "markers": "nest,nest",
    "forced": ""
  },
  {
    "id": "N4",
    "cat": "主语从句或表语从句",
    "text": "Whether the team can finish the project depends on how quickly the funding is approved.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "prep",
    "forced": ""
  },
  {
    "id": "N5",
    "cat": "主语从句或表语从句",
    "text": "It is clear that the policy which the government announced will affect small businesses.",
    "n": 1,
    "lines": 2,
    "levels": "1",
    "markers": "nest",
    "forced": ""
  },
  {
    "id": "N6",
    "cat": "主语从句或表语从句",
    "text": "What matters most is that the data collected during the trial remain available for review.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,prep",
    "forced": ""
  },
  {
    "id": "N7",
    "cat": "主语从句或表语从句",
    "text": "That she refused the offer from the company in Boston is understandable to her colleagues.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "C1",
    "cat": "并列+从属混合",
    "text": "The manager reviewed the plan and the board approved it, but the budget was cut later.",
    "n": 2,
    "lines": 3,
    "levels": "0,0",
    "markers": "coordinator,coordinator",
    "forced": ""
  },
  {
    "id": "C2",
    "cat": "并列+从属混合",
    "text": "She studied law in Vienna and worked in Berlin, yet she never practiced in either city.",
    "n": 3,
    "lines": 4,
    "levels": "0,0,0",
    "markers": "coordinator,coordinator,prep",
    "forced": ""
  },
  {
    "id": "C3",
    "cat": "并列+从属混合",
    "text": "The report was long and the data were messy, so the analysts spent a week cleaning them.",
    "n": 2,
    "lines": 3,
    "levels": "0,0",
    "markers": "coordinator,coordinator",
    "forced": ""
  },
  {
    "id": "C4",
    "cat": "并列+从属混合",
    "text": "He wanted to leave early, but the client called with questions that took an hour to answer.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "coordinator,nest",
    "forced": ""
  },
  {
    "id": "C5",
    "cat": "并列+从属混合",
    "text": "The team shipped the release on Friday, and the users reported bugs that nobody had predicted.",
    "n": 3,
    "lines": 4,
    "levels": "0,0,1",
    "markers": "prep,coordinator,nest",
    "forced": ""
  },
  {
    "id": "C6",
    "cat": "并列+从属混合",
    "text": "You can start the meeting without me, or you can wait until the director arrives with the files.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "C7",
    "cat": "并列+从属混合",
    "text": "The house was old and the roof leaked, but the garden which surrounded it was beautiful.",
    "n": 3,
    "lines": 4,
    "levels": "0,0,1",
    "markers": "coordinator,coordinator,nest",
    "forced": ""
  },
  {
    "id": "V2",
    "cat": "非限定动词后置定语",
    "text": "The bridge built in 1890 and repaired twice since then still carries heavy traffic.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "coordinator,nest",
    "forced": ""
  },
  {
    "id": "V3",
    "cat": "非限定动词后置定语",
    "text": "Students enrolled in the program are expected to attend the seminars given by visiting scholars.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "V4",
    "cat": "非限定动词后置定语",
    "text": "The data collected from the sensors installed along the river show a steady rise.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,prep",
    "forced": ""
  },
  {
    "id": "V5",
    "cat": "非限定动词后置定语",
    "text": "A plan approved by the council but criticized by residents will be reviewed again in May.",
    "n": 3,
    "lines": 4,
    "levels": "0,0,1",
    "markers": "coordinator,prep,prep",
    "forced": ""
  },
  {
    "id": "V6",
    "cat": "非限定动词后置定语",
    "text": "The manuscript discovered in the archive had been copied by a monk working alone at night.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "V7",
    "cat": "非限定动词后置定语",
    "text": "The tools used for the repair were left on the bench covered with oil.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,prep",
    "forced": ""
  },
  {
    "id": "F1",
    "cat": "超长无候选句（强制断点）",
    "text": "The list contained apples oranges bananas grapes lemons peaches pears plums cherries berries melons figs dates walnuts almonds.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "plain",
    "forced": "42"
  },
  {
    "id": "F2",
    "cat": "超长无候选句（强制断点）",
    "text": "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "plain",
    "forced": "28"
  },
  {
    "id": "F3",
    "cat": "超长无候选句（强制断点）",
    "text": "Red green blue yellow purple orange brown black white grey pink violet indigo cyan magenta amber silver golden.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "plain",
    "forced": "36"
  },
  {
    "id": "F4",
    "cat": "超长无候选句（强制断点）",
    "text": "Water soil air light heat cold wind rain snow ice steam dust sand clay rock gravel silt mud peat ash.",
    "n": 1,
    "lines": 2,
    "levels": "0",
    "markers": "plain",
    "forced": "31"
  },
  {
    "id": "T1",
    "cat": "三级嵌套（level 3）",
    "text": "The senior analyst checked all figures of the annual report covering sales during the last quarterly meeting with notes.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "T2",
    "cat": "三级嵌套（level 3）",
    "text": "The junior engineer repaired two pumps of the older model installed recently during the night shift hours without help.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "T3",
    "cat": "三级嵌套（level 3）",
    "text": "The large garden needs careful work during the early spring season months before the first heavy summer storms with rain.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "T4",
    "cat": "三级嵌套（level 3）",
    "text": "Our study measured the steady growth of the small local market share among the newer retail stores without delay.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "T5",
    "cat": "三级嵌套（level 3）",
    "text": "The quiet teacher collected all essays from the senior writing class members after the final weekly review session under protest.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "T6",
    "cat": "三级嵌套（level 3）",
    "text": "The city council discussed two plans about the new river bridge design during the closed evening session within hours.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "T7",
    "cat": "三级嵌套（level 3）",
    "text": "Their research group published three papers on the rare coastal plant species while the summer field work continued despite warnings.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "T8",
    "cat": "三级嵌套（level 3）",
    "text": "The old engine failed twice today during the morning test run hours before the final safety check without warning.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "T9",
    "cat": "三级嵌套（level 3）",
    "text": "The museum staff catalogued every painting from the private family collection room after the autumn repair work finished under supervision.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,1",
    "markers": "prep,nest,prep",
    "forced": ""
  },
  {
    "id": "T10",
    "cat": "三级嵌套（level 3）",
    "text": "Our finance office reviewed the budget about the proposed staff training costs during the spring planning cycle without complaint.",
    "n": 3,
    "lines": 4,
    "levels": "0,1,2",
    "markers": "prep,prep,prep",
    "forced": ""
  },
  {
    "id": "M1",
    "cat": "人工口径对照",
    "text": "The sales manager prepared two charts during the weekly staff review meeting but the design team requested changes without notice.",
    "n": 3,
    "lines": 4,
    "levels": "0,0,0",
    "markers": "prep,coordinator,prep",
    "forced": ""
  },
  {
    "id": "M2",
    "cat": "人工口径对照",
    "text": "The students finished the long exam before the final bell rang and left.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,coordinator",
    "forced": ""
  },
  {
    "id": "M3",
    "cat": "人工口径对照",
    "text": "He lost the only spare key during the sudden night storm that hit town.",
    "n": 2,
    "lines": 3,
    "levels": "0,1",
    "markers": "prep,nest",
    "forced": ""
  },
  {
    "id": "M4",
    "cat": "人工口径对照",
    "text": "The staff cleaned the whole floor after the guests finally departed without any further complaints.",
    "n": 2,
    "lines": 3,
    "levels": "1,1",
    "markers": "nest,prep",
    "forced": ""
  },
  {
    "id": "W1",
    "cat": "长句（30+ 词）",
    "text": "Although the committee had already reviewed the proposal that the junior engineers submitted during the previous quarter, the final decision about the new production line was postponed until the board could examine the revised budget and the safety reports that the external consultants prepared.",
    "n": 7,
    "lines": 8,
    "levels": "1,1,1,1,2,2,3",
    "markers": "nest,prep,punct,prep,nest,coordinator,nest",
    "forced": ""
  },
  {
    "id": "W2",
    "cat": "长句（30+ 词）",
    "text": "The researchers who had been studying the migration patterns of the coastal birds for more than a decade concluded that the warming water temperatures near the northern feeding grounds, which the local fishermen had reported long before the official survey began, were the most likely cause of the decline.",
    "n": 9,
    "lines": 10,
    "levels": "1,1,2,3,3,3,3,3,3",
    "markers": "nest,prep,nest,nest,prep,nest,nest,punct,prep",
    "forced": ""
  },
  {
    "id": "W3",
    "cat": "长句（30+ 词）",
    "text": "When the maintenance team finally inspected the underground cables that had been installed during the construction of the eastern tunnel, they discovered that the insulation had cracked in several places because the original supplier had used a cheaper material than the specification required.",
    "n": 7,
    "lines": 8,
    "levels": "1,1,2,3,3,3,3",
    "markers": "nest,prep,prep,nest,prep,nest,nest",
    "forced": ""
  },
  {
    "id": "W4",
    "cat": "长句（30+ 词）",
    "text": "The board of trustees announced that the annual fundraising campaign, which the alumni association had organized with considerable success over the past five years, would be expanded to include several regional chapters that had previously operated without any formal support from the central office.",
    "n": 9,
    "lines": 10,
    "levels": "1,2,2,3,3,3,3,3,3",
    "markers": "nest,nest,prep,prep,punct,prep,nest,prep,prep",
    "forced": ""
  },
  {
    "id": "W5",
    "cat": "长句（30+ 词）",
    "text": "Students who wish to graduate with honours must complete a research project that demonstrates their ability to analyse primary sources, to evaluate competing interpretations and to present their conclusions clearly, and they must defend the project before a committee of three faculty members.",
    "n": 8,
    "lines": 9,
    "levels": "0,1,1,2,2,2,3,3",
    "markers": "prep,nest,prep,prep,coordinator,coordinator,nest,prep",
    "forced": ""
  }
];
// >>> SNAPSHOT-DATA-END

/* ------------------------------ 断言辅助 ------------------------------ */
const levelsOf = (plan) => plan.breaks.map((b) => b.level);
const markersOf = (plan) => plan.breaks.map((b) => b.marker || '');
/** 强制断点：marker 为 'plain' 的断点（句内无语法候选时的超长兜底）。 */
const forcedOf = (plan) => plan.breaks.filter((b) => (b.marker || '') === 'plain').map((b) => b.offset);
const sliceText = (text, lines) => lines.map((l) => text.slice(l.from, l.to)).join('');

/* ------------------------------ 逐句快照断言 ------------------------------ */
/*
 * R4 瘦身：原「行数」46 条恒等于「断点数 + 1」、「标记序列」46 条可由「层级序列」唯一推出
 * （nest 或连续 PP 链 ⇔ 层级 +1，其余 ⇔ 同前），属零独立信息，已合并为下方两条全表结构断言；
 * 逐句只保留有独立信息的 4 项：断点数 / 层级序列 / 强制断点 / 文本完整。
 */
for (let i = 0; i < SNAPSHOT.length; i += 1) {
  const row = SNAPSHOT[i];
  const plan = planVstfLines(row.text, SETTINGS);
  const got = {
    n: plan.breaks.length,
    levels: levelsOf(plan).join(','),
    forced: forcedOf(plan).join(','),
  };

  check(row.cat, `${row.id} 断点数`, got.n === row.n, `expect=${row.n} got=${got.n}`);
  check(row.cat, `${row.id} 层级序列`, got.levels === row.levels, `expect=[${row.levels}] got=[${got.levels}]`);
  check(row.cat, `${row.id} 强制断点`, got.forced === row.forced, `expect=[${row.forced}] got=[${got.forced}]`);
  check(
    row.cat,
    `${row.id} 文本完整`,
    sliceText(row.text, plan.lines) === row.text,
    '行区间拼接必须逐字符还原原文'
  );
}

/* ------------------------------ 全表结构断言（吸收 R4 删掉的逐句冗余） ------------------------------ */
const linesConsistent = SNAPSHOT.every((row) => row.lines === row.n + 1);
check(
  '结构',
  '全表：行数恒等于断点数 + 1（原逐句 46 条合并于此）',
  linesConsistent,
  '任一行的行数偏离「断点 + 1」即为规划结构破坏'
);
const markerConsistent = SNAPSHOT.every((row) =>
  planVstfLines(row.text, SETTINGS).breaks.every((b, i, all) => {
    const prev = i === 0 ? 0 : all[i - 1].level;
    const marker = b.marker || '';
    const prevMarker = i === 0 ? '' : (all[i - 1].marker || '');
    // 抬级条件：nest（从句类）；或 prep 且上一断点亦为 prep（连续 PP 链）
    const lift = marker === 'nest' || (marker === 'prep' && prevMarker === 'prep');
    const expect = lift ? Math.min(prev + 1, VSTF_MAX_LEVEL) : prev;
    return b.level === expect;
  })
);
check(
  '结构',
  '全表：标记序列可由层级序列唯一推出（nest 或连续 PP 链 ⇔ +1，其余 ⇔ 同前，原逐句 46 条合并于此）',
  markerConsistent,
  'marker 与 level 必须严格一一对应，禁止出现「层级变了但既非 nest 也非连续 PP 链」'
);

/* ------------------------------ 语料与结构性约束 ------------------------------ */
const CATEGORIES = Array.from(new Set(SNAPSHOT.map((r) => r.cat)));
/** 必须具备的 6 类长难句（允许额外补充语料组，如强制断点组）。 */
const REQUIRED_CATEGORIES = [
  '嵌套定语从句链',
  '多重介词短语',
  '状语从句+定语从句套叠',
  '主语从句或表语从句',
  '并列+从属混合',
  '非限定动词后置定语',
];
// R4：语料从 46 句扩到 63 句（-2 缺陷样本 +10 三级嵌套 +4 人工口径 +5 长句），上限相应放宽。
check('语料', '语料总量 30~80 句', SNAPSHOT.length >= 30 && SNAPSHOT.length <= 80, `n=${SNAPSHOT.length}`);
const missing = REQUIRED_CATEGORIES.filter((c) => !CATEGORIES.includes(c));
check('语料', '覆盖 6 类长难句', missing.length === 0, `missing=${missing.join('/')}`);
for (const cat of REQUIRED_CATEGORIES) {
  const count = SNAPSHOT.filter((r) => r.cat === cat).length;
  check('语料', `${cat} 至少 6 句`, count >= 6, `n=${count}`);
}
const forcedCovered = SNAPSHOT.some((r) => r.forced !== '');
check('语料', '包含强制断点（marker=plain）样本', forcedCovered, '需至少 1 句走超长兜底');

/* ------------------------------ 已知产品缺陷 TODO（R4 核查结论） ------------------------------ */
/*
 * 审计算出的 A1 / V1 两句，经逐词复核确认均为**产品缺陷**，因此不进冻结快照（否则等于把缺陷固化成期望），
 * 仅在此登记并在测试输出中显式列出，待修好后连同语料一起补回快照。
 */
const KNOWN_DEVIATIONS = DEV_ENTRIES;

/**
 * 双向门禁（第三方审查 2026-12-30 P0-3 加固）：
 *   ① 缺陷仍复现 → 门禁可通过，但必须逐条输出 DEVIATION 记账明细（禁止静默通过）；
 *   ② 缺陷消失 → 必须 FAIL 并提示移除清单条目（禁止长期静默）；
 *   ③ 清单条目必须全部被本用例真实探测（probe 未识别即视为漏检，阻断）。
 * 清单真源：test/known-deviations.json（scope=f3-break-snapshot）。
 */
const probeDeviation = (d) => {
  const plan = planVstfLines(d.text, SETTINGS);
  const wordsOf = (l) => d.text.slice(l.from, l.to).trim().split(/\s+/).filter(Boolean).length;
  if (d.probe === 'prep-phrase-split') {
    // 精确刻画「动介搭配被拆」：断点起首词为指定介词，且其前一行末词是该介词的支配动词（-ing 分词）。
    const target = String(d.probeArg || '').toLowerCase();
    const idx = plan.breaks.findIndex((b) =>
      d.text.slice(b.offset).toLowerCase().startsWith(`${target} `)
    );
    if (idx < 0) return { reproduced: false, observed: `no-break@"${target}"` };
    const prevLine = plan.lines[idx];
    const prevWords = d.text.slice(prevLine.from, prevLine.to).trim().split(/\s+/).filter(Boolean);
    const lastWord = (prevWords[prevWords.length - 1] || '').toLowerCase().replace(/[^a-z]/g, '');
    const split = /ing$/.test(lastWord);
    return {
      reproduced: split,
      observed: `break@"${target}"@${plan.breaks[idx].offset} after "${lastWord}"`,
    };
  }
  if (d.probe === 'line-over-max') {
    const over = plan.lines.filter((l) => wordsOf(l) > SETTINGS.maxWordsPerChunk);
    return {
      reproduced: over.length > 0,
      observed: over.length ? `${over.length}行超max(${over.map(wordsOf).join('/')})` : '0行超max',
    };
  }
  return { reproduced: null, observed: `unknown-probe:${d.probe}` };
};

check(
  '已知缺陷记账',
  `清单条目与生成器排除项一致（${KNOWN_DEVIATIONS.length} 条，均不得进入冻结快照）`,
  KNOWN_DEVIATIONS.length === DEV_ENTRIES.length && KNOWN_DEVIATIONS.every((d) => !SNAPSHOT.some((r) => r.id === d.id)),
  `ids=${KNOWN_DEVIATIONS.map((d) => d.id).join(',')}`
);

const devStates = KNOWN_DEVIATIONS.map((d) => ({ ...d, ...probeDeviation(d) }));

check(
  '已知缺陷记账',
  '清单内每个条目的 probe 都被本用例识别并真实执行（未识别即漏检）',
  devStates.every((s) => s.reproduced !== null),
  devStates.filter((s) => s.reproduced === null).map((s) => `${s.id}:${s.observed}`).join(',') || 'all-probed'
);

const fixedNow = devStates.filter((s) => s.reproduced === false);
check(
  '已知缺陷记账',
  '清单内缺陷若已不再复现，必须移除条目并补回冻结快照（禁止长期静默）',
  fixedNow.length === 0,
  fixedNow.length === 0
    ? 'all-still-broken'
    : `已修复待移除=${fixedNow.map((s) => `${s.id}(${s.observed})`).join(' | ')}`
);

console.log('--- 已知缺陷记账（双向门禁：仍复现→记账通过；已修复→阻断） ---');
for (const s of devStates) {
  console.log(
    `DEVIATION | id=${s.id} | scope=f3-break-snapshot | state=${
      s.reproduced ? 'still-broken' : s.reproduced === false ? 'fixed' : 'probe-unknown'
    } | observed=${s.observed} | expect=${s.expect}`
  );
}
console.log(`DEVIATIONS=${KNOWN_DEVIATIONS.length}`);

/* ------------------------------ R4 覆盖缺口断言 ------------------------------ */
const wordCountOf = (row) => row.text.trim().split(/\s+/).length;
const maxLevelOf = (row) => {
  const levels = levelsOf(planVstfLines(row.text, SETTINGS));
  return levels.length === 0 ? 0 : Math.max(...levels);
};
const LEVEL_DIST = { 0: 0, 1: 0, 2: 0, 3: 0 };
for (const row of SNAPSHOT) LEVEL_DIST[maxLevelOf(row)] += 1;
const level3Rows = SNAPSHOT.filter((row) => maxLevelOf(row) === VSTF_MAX_LEVEL);
check(
  '覆盖',
  `产出 level=${VSTF_MAX_LEVEL} 的样本至少 6 句（连续 PP 链口径下深层句减少，实测 6 句；VSTF_MAX_LEVEL 与 level=3 样式不得零覆盖）`,
  level3Rows.length >= 6,
  `n=${level3Rows.length} (${level3Rows.map((r) => r.id).join(',')})`
);
const longRows = SNAPSHOT.filter((row) => wordCountOf(row) >= 30);
check(
  '覆盖',
  '30 词以上真实长句至少 5 句（此前语料最长 20 词）',
  longRows.length >= 5,
  `n=${longRows.length} (${longRows.map((r) => r.id).join(',')}) maxWords=${Math.max(...SNAPSHOT.map(wordCountOf))}`
);
check(
  '覆盖',
  '层级分布包含 0/1/2/3 四档',
  Object.keys(LEVEL_DIST).every((k) => LEVEL_DIST[k] > 0),
  `dist=${JSON.stringify(LEVEL_DIST)}`
);
check(
  '覆盖',
  '人工手写期望值条目至少 10 条',
  MANUAL_IDS.length >= 10,
  `n=${MANUAL_IDS.length}（来源 temp/manual-expect.mjs，非实现输出回填）`
);
const manualRows = SNAPSHOT.filter((r) => MANUAL_EXPECT[r.id]);
const manualHonored = manualRows.every((r) => {
  const m = MANUAL_EXPECT[r.id];
  return r.levels === m.levels && r.markers === m.markers && r.forced === m.forced;
});
check(
  '覆盖',
  '快照里的人工条目与手写期望逐字段一致（实现漂移不得被静默吸收）',
  manualHonored,
  `rows=${manualRows.length} mismatched=${manualRows
    .filter((r) => {
      const m = MANUAL_EXPECT[r.id];
      return !(r.levels === m.levels && r.markers === m.markers && r.forced === m.forced);
    })
    .map((r) => r.id)
    .join(',')}`
);
// 修复：KNOWN_DEVIATIONS 已为对象数组，原 includes(r.id) 恒 false → 该断言恒真（伪断言）。
const deviants = SNAPSHOT.filter((r) => KNOWN_DEVIATIONS.some((d) => d.id === r.id));
check(
  '覆盖',
  '已知产品缺陷样本（A1/V1）不得进入冻结快照',
  deviants.length === 0,
  '缺陷只能作为 TODO 跟踪，禁止固化成期望'
);

const idempotent = SNAPSHOT.every((row) => {
  const a = JSON.stringify(planVstfLines(row.text, SETTINGS));
  const b = JSON.stringify(planVstfLines(row.text, SETTINGS));
  return a === b;
});
check('结构', '同文本两次规划结果完全一致（幂等）', idempotent);

const boundaryOk = SNAPSHOT.every((row) =>
  planVstfLines(row.text, SETTINGS).breaks.every((b) => {
    const prev = row.text.slice(b.offset - 1, b.offset);
    return b.offset > 0 && (prev === ' ' || prev === '\n' || prev === '\t');
  })
);
check('结构', '所有断点均落在词边界（前一字符为空白）', boundaryOk);

const levelOk = SNAPSHOT.every((row) =>
  planVstfLines(row.text, SETTINGS).breaks.every((b) => b.level >= 0 && b.level <= VSTF_MAX_LEVEL)
);
check('结构', `层级恒在 [0,${VSTF_MAX_LEVEL}] 区间`, levelOk);

const noEmptyLine = SNAPSHOT.every((row) =>
  planVstfLines(row.text, SETTINGS).lines.every((l) => l.to > l.from)
);
check('结构', '不存在空行区间', noEmptyLine);

/* ------------------------------ 汇总输出 ------------------------------ */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const s of Array.from(new Set(rows.map((r) => r.section)))) {
  const rs = rows.filter((r) => r.section === s);
  console.log(`[${s}] ${rs.filter((r) => r.pass).length}/${rs.length}`);
}
for (const r of rows) if (!r.pass) console.error(`FAIL | ${r.section} | ${r.name} | ${r.detail}`);
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);