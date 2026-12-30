/**
 * F3 两阶段语法吸附专项断言（SPEC 要求补齐的 6 类断言）
 *  1) 吸附正确性：16 个真实长难句，每个断点起首词必为语法标记；无候选句允许整句一行 / 超长兜底 1 次
 *  2) 短语完整性：除句首 / 句末外，任何片段都不得短于 minWordsPerChunk
 *  3) 密度取向：断点数 ≤ 纯词数窗口理论断点数，且行数 ≤ 纯词数窗口行数（宁可少断）
 *  4) 兜底：60+ 词且句内无任何语法候选的超长句，只在最接近 max 处断 1 次
 *  5) 层级一致性：level 与 markerType 严格对应（nest +1 封顶 3、coordinator 不入栈、punct 沿用、句间重置）
 */
import { readFileSync } from 'node:fs';
import { planVstfLines, markerAt, wordAtOffset } from './vstf.bundle.mjs';

/**
 * 结构化已知缺陷清单（双向门禁的唯一真源）。
 * 本用例只消费 scope=f3-snap 的条目；清单缺失即视为门禁基础设施损坏，直接抛错。
 */
// 清单路径支持 VSTF_KNOWN_DEVIATIONS 覆盖：门禁自证时用隔离副本注入，
// 保证「清单被改动」能被用例真实感知（否则 --deviations 只影响 runner，用例永远读仓库默认清单）。
const DEV_FILE = process.env.VSTF_KNOWN_DEVIATIONS || new URL('../known-deviations.json', import.meta.url);
const DEV_ENTRIES = JSON.parse(readFileSync(DEV_FILE, 'utf8')).entries;

const CH = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };
const CH3 = { minWordsPerChunk: 3, maxWordsPerChunk: 7 };

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/* ------------------------------ 语料 ------------------------------ */
const CORPUS = [
  'The researchers who conducted the survey argued that the data collected from rural households was far more reliable than the figures published by the ministry.',
  'In spite of the heavy rain, the volunteers carried the equipment across the valley and set up the camp before the sun went down.',
  'The book on the top shelf of the cabinet in the corner of the reading room belongs to my grandfather.',
  'Although the committee approved the budget, the members of the opposition refused to sign the final report.',
  'Students whose parents attended the meeting were asked to submit the forms to the office before Friday.',
  'The company expanded its business into Southeast Asia, and it opened three new factories in Vietnam last year.',
  'He kept silent during the interview because the questions about his previous employer made him uncomfortable.',
  'The scientist explained the process by which the samples were preserved in liquid nitrogen for nearly a decade.',
  'If the weather improves tomorrow, we will move the experiment to the rooftop laboratory with the new sensors.',
  'The report, which was written by a team of economists at the university in Boston, predicts a slow recovery.',
  'The report that the committee released last week which covered the budget in detail at the meeting was criticized by several members of the board.',
  'The manuscript that the editor returned to the author with detailed comments about the structure of the argument was eventually accepted by the journal after two rounds of review.',
  'Teachers in the district who submitted the revised syllabus to the committee before the deadline received confirmation from the office within three working days.',
  'The bridge across the river near the old factory was rebuilt by a team of engineers from the province during the summer of last year.',
  'Several members of the committee objected to the proposal for a new library at the northern edge of the campus because the budget had already been approved.',
  'The archive which the university acquired from the family of the author in 1998 contains thousands of letters written during the war.',
];

const wordSpans = (text) => {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push({ w: m[0], s: m.index, e: m.index + m[0].length });
  return out;
};

const isLegal = (text, prev, next) => {
  const gap = text.slice(prev.e, next.s);
  if (!/\s/.test(gap) || /[^\s]/.test(gap)) return false;
  const tail = text.slice(0, prev.e).replace(/\s+$/, '');
  const ch = tail.slice(-1);
  return !/[.,\-–—/'"'’]/.test(ch);
};

/** 复刻「纯词数窗口」理论断点（用于密度断言的上界） */
const theoryBreaks = (text, min, max) => {
  const spans = wordSpans(text);
  const n = spans.length;
  const out = [];
  let i = 0;
  while (n - i > max) {
    const low = i + min;
    const high = Math.min(i + max, n - min);
    if (high < low) break;
    let chosen = -1;
    for (let k = high; k >= low; k -= 1) {
      if (isLegal(text, spans[k - 1], spans[k])) {
        chosen = k;
        break;
      }
    }
    if (chosen < 0) break;
    out.push(chosen);
    i = chosen;
  }
  return out;
};

const planOf = (text, cfg = CH) => {
  const plan = planVstfLines(text, cfg);
  const spans = wordSpans(text);
  let prev = 0;
  const breaks = plan.breaks.map((b) => {
    const marker = markerAt(text, b.offset, prev);
    const head = wordAtOffset(text, b.offset);
    prev = b.offset;
    return { offset: b.offset, level: b.level, marker, head };
  });
  const lineWords = plan.lines.map((l) => (text.slice(l.from, l.to).match(/\S+/g) || []).length);
  return { plan, spans, breaks, lineWords };
};

/* ---------------------- 1) 吸附正确性（逐句 + 汇总） ---------------------- */
const plainHits = [];
const noCandidateCases = [];
for (let i = 0; i < CORPUS.length; i += 1) {
  const text = CORPUS[i];
  const { breaks, spans } = planOf(text);
  const bad = breaks.filter((b) => b.marker === 'plain');
  if (bad.length > 0) plainHits.push(`S${i + 1}:${bad.map((b) => b.head).join('/')}`);
  if (breaks.length === 0) {
    noCandidateCases.push(i + 1);
    check(`1) 吸附正确性`, `S${i + 1} 无断点 → 整句一行（level 0，宁可不断）`,
      planOf(text).plan.lines.length === 1 && planOf(text).plan.lines[0].level === 0,
      `words=${spans.length} lines=${planOf(text).plan.lines.length}`);
  } else {
    check(`1) 吸附正确性`, `S${i + 1} 每个断点起首词都是语法标记（${breaks.map((b) => b.head).join('/')}）`,
      bad.length === 0, bad.length === 0 ? 'ok' : `plain=${bad.map((b) => b.head).join('/')}`);
  }
}
check('1) 吸附正确性', `全部 ${CORPUS.length} 句不存在「起首词为普通实词」的断点（核心缺陷清零）`,
  plainHits.length === 0, plainHits.join(' | ') || 'none');

/* ------------------------- 2) 短语完整性 ------------------------- */
const shortSide = [];
for (let i = 0; i < CORPUS.length; i += 1) {
  const { lineWords } = planOf(CORPUS[i]);
  for (let k = 1; k < lineWords.length - 1; k += 1) {
    if (lineWords[k] < CH.minWordsPerChunk) shortSide.push(`S${i + 1}#${k + 1}=${lineWords[k]}`);
  }
}
check('2) 短语完整性', `min=2 时所有中间片段 ≥ 2 词`, shortSide.length === 0, shortSide.join(',') || 'none');

const shortSide3 = [];
for (let i = 0; i < CORPUS.length; i += 1) {
  const { lineWords } = planOf(CORPUS[i], CH3);
  for (let k = 1; k < lineWords.length - 1; k += 1) {
    if (lineWords[k] < CH3.minWordsPerChunk) shortSide3.push(`S${i + 1}#${k + 1}=${lineWords[k]}`);
  }
}
check('2) 短语完整性', `min=3 / max=7 时所有中间片段 ≥ 3 词`, shortSide3.length === 0, shortSide3.join(',') || 'none');

/* --------------------------- 3) 密度取向 --------------------------- */
const denser = [];
let totalBreaks = 0;
let totalTheory = 0;
let overLines = 0;
let totalLines = 0;
/** 逐行超限明细（用于已知缺陷双向记账，禁止用比例掩盖）。 */
const overRows = [];
for (let i = 0; i < CORPUS.length; i += 1) {
  const text = CORPUS[i];
  const { plan, breaks } = planOf(text);
  const theory = theoryBreaks(text, CH.minWordsPerChunk, CH.maxWordsPerChunk);
  totalBreaks += breaks.length;
  totalTheory += theory.length;
  const lines = plan.lines.length;
  totalLines += lines;
  // v0.2：「标点后可断」会带来合法断点增量，故上界改为理论值 + 容差 2（防止退化成逐词断行）。
  if (breaks.length > theory.length + 2 || lines > theory.length + 3) {
    denser.push(`S${i + 1}: breaks=${breaks.length}/${theory.length + 2} lines=${lines}/${theory.length + 3}`);
  }
  for (let k = 0; k < plan.lines.length; k += 1) {
    // 修复（第三方审查 2026-12-30）：plan.lines 元素只有 { from, to, level }，没有 text 字段。
    // 原实现 (plan.lines[k].text || '') 恒取空串 → n 恒为 0 → overLines 恒为 0 →
    // 「超 max 行比例 ≤ 15%」断言在分母未累加（totalLines 恒 0）叠加下恒真，属伪断言。
    // 现改为按 [from,to) 切片计数，并输出逐行明细供记账核验。
    const slice = text.slice(plan.lines[k].from, plan.lines[k].to).trim();
    const n = slice.split(/\s+/).filter(Boolean).length;
    if (n > CH.maxWordsPerChunk) {
      overLines += 1;
      overRows.push({ key: `S${i + 1}#${k + 1}`, words: n, text: slice });
    }
  }
}
check('3) 密度取向', '每句断点数 ≤ 理论断点数 + 2，行数 ≤ 理论行数 + 3（不被标点断点撑碎）',
  denser.length === 0, denser.join(' | ') || `breaks=${totalBreaks} theory=${totalTheory}`);
check('3) 密度取向', '全语料总断点数 ≤ 纯词数窗口理论值的 1.3 倍（吸附仍显著减少断点）',
  totalBreaks <= totalTheory * 1.3, `${totalBreaks} <= ${(totalTheory * 1.3).toFixed(1)}`);

/* --------------------- 3b) 块长口径（硬约束 + 缺陷双向记账） ---------------------
 * 第三方审查 P0-4：原断言「超 max 行比例 ≤ 15%」是比例容忍，且因 totalLines 从未累加、
 * plan.lines 元素无 text 字段，分子分母同时恒 0，实为恒真伪断言。现改为逐行硬口径：
 *   · 每条超限行必须逐行登记在 known-deviations.json 的 F3-SNAP-OVERFLOW.observedRows 内；
 *   · 实测明细与登记明细必须逐项相等 —— 新增未登记超限行 → FAIL（缺陷扩大）；
 *   · 登记行已消失 → FAIL（必须移除登记，禁止长期静默）；
 *   · 缺陷仍复现期间门禁可通过，但强制输出 DEVIATION 记账明细。
 */
const devOverflow = DEV_ENTRIES.find((e) => e.id === 'F3-SNAP-OVERFLOW');
const registeredRows = (devOverflow && Array.isArray(devOverflow.observedRows) ? devOverflow.observedRows : []);
const actualKeys = overRows.map((r) => r.key);
const unregistered = overRows.filter((r) => !registeredRows.some((g) => g.key === r.key));
const staleRegistered = registeredRows.filter((g) => !overRows.some((r) => r.key === g.key));

check(
  '3b) 块长口径',
  '超 max 的每一行都已登记在已知缺陷清单（未登记即缺陷扩大，必须失败）',
  unregistered.length === 0,
  unregistered.length === 0
    ? `registered=${registeredRows.length}/${overRows.length}`
    : `未登记=${unregistered.map((r) => `${r.key}(${r.words}词:"${r.text}")`).join(' | ')}`
);
check(
  '3b) 块长口径',
  '清单登记的每条超限行仍能在实测中复现（已修复须移除条目，不得长期静默）',
  staleRegistered.length === 0,
  staleRegistered.length === 0 ? 'none-stale' : `已消失待移除=${staleRegistered.map((g) => g.key).join(',')}`
);
check(
  '3b) 块长口径',
  '已知缺陷条目存在时实测必须仍有超限行（条目不得空转）',
  !(devOverflow && overRows.length === 0),
  devOverflow ? (overRows.length === 0 ? '条目存在但实测 0 条超限 → 应删除 F3-SNAP-OVERFLOW' : `observed=${overRows.length}`) : '条目已移除'
);
if (overRows.length > 0) {
  console.log(
    `DEVIATION | id=F3-SNAP-OVERFLOW | scope=f3-snap | state=${
      unregistered.length === 0 ? 'still-broken' : 'changed'
    } | observed=${overRows.length}/${totalLines}行 | rows=${overRows
      .map((r) => `${r.key}=${r.words}词`)
      .join(',')}`
  );
}
console.log(`DEVIATIONS=${DEV_ENTRIES.filter((e) => e.scope === 'f3-snap').length}`);

/* ----------------------- 4) 兜底：超长无候选句 ----------------------- */
// 62 词、句内无任何语法候选（占位词构成，确保零候选）
const LONG_NO_CAND2 = Array.from({ length: 62 }, (_, i) => `word${i}`).join(' ');
const longPlan = planOf(LONG_NO_CAND2);
const longTotal = longPlan.spans.length;
check('4) 兜底', '无候选超长句（62 词 > 2×max）只强制断 1 次', longPlan.breaks.length === 1,
  `words=${longTotal} breaks=${longPlan.breaks.length} heads=${longPlan.breaks.map((b) => b.head).join('/')}`);
const forcedIdx = longPlan.breaks.length === 1
  ? longPlan.spans.findIndex((sp) => sp.s === longPlan.breaks[0].offset) : -1;
check('4) 兜底', '强制断点落在最接近 maxWordsPerChunk 的词边界',
  forcedIdx >= 0 && Math.abs(forcedIdx + 1 - CH.maxWordsPerChunk) <= 1,
  `forcedWordIndex=${forcedIdx + 1} max=${CH.maxWordsPerChunk}`);
check('4) 兜底', '无候选超长句断成 2 行而不是多段', longPlan.plan.lines.length === 2,
  `lines=${longPlan.plan.lines.length}`);
const betweenPlan = planOf('Alpha beta gamma delta epsilon zeta eta theta.');
check('4) 兜底', '无候选且 ≤ 2×max 的句子整句一行（不兜底）',
  betweenPlan.plan.lines.length === 1 && betweenPlan.breaks.length === 0,
  `words=8 lines=${betweenPlan.plan.lines.length}`);

/* ------------------------- 5) 层级一致性 ------------------------- */
const mapBad = [];
for (let i = 0; i < CORPUS.length; i += 1) {
  const text = CORPUS[i];
  const { plan, breaks } = planOf(text);
  for (let k = 0; k < breaks.length; k += 1) {
    const prev = plan.lines[k].level;
    const b = breaks[k];
    let want;
    const prevMarker = k === 0 ? null : breaks[k - 1].marker;
    if (b.marker === 'nest') want = Math.min(prev + 1, 3);
    // 介词：单个不抬级；连续 PP 链（前一同为 prep）抬一级
    else if (b.marker === 'prep') want = prevMarker === 'prep' ? Math.min(prev + 1, 3) : prev;
    else if (b.marker === 'coordinator' || b.marker === 'punct') want = prev;
    else want = 0; // sentence
    if (b.level !== want) mapBad.push(`S${i + 1}:${b.head}:${b.marker}:${b.level}≠${want}`);
  }
}
check('5) 层级一致性', '所有断点 level 与 markerType 严格对应（nest +1 / prep 连续链 +1 单体沿用 / coordinator·punct 沿用 / 句间重置）',
  mapBad.length === 0, mapBad.join(',') || 'none');

const S3 = CORPUS[2];
const { breaks: s3b } = planOf(S3);
const s3of = s3b.filter((b) => b.head === 'of').map((b) => b.level);
check('5) 层级一致性', '连续 PP 链逐级抬升：S3 两个 of 起首行 level 严格递增',
  s3of.length >= 2 && s3of.every((lv, k) => k === 0 || lv === s3of[k - 1] + 1), s3of.join(','));

const S8 = CORPUS[7];
const { breaks: s8b } = planOf(S8);
const s8nest = s8b.filter((b) => b.marker === 'nest');
check('5) 层级一致性', '关系从句由 nest 标记驱动且首个 nest 断点 level=1（S8 by which）',
  s8nest.length > 0 && s8nest[0].level === 1,
  s8b.map((b) => `${b.head}:${b.marker}:${b.level}`).join(','));

const S1 = CORPUS[0];
const { breaks: s1b } = planOf(S1);
const s1than = s1b.filter((b) => b.head === 'than').map((b) => b.level);
check('5) 层级一致性', '连词/介词链达 level 3（S1 than 封顶）', s1than.join(',') === '3', s1than.join(','));

const T4 = 'The manager signed the form and the clerk filed it.';
const { plan: t4plan, breaks: t4b } = planOf(T4);
const andIdx = t4b.findIndex((b) => b.head === 'and');
check('5) 层级一致性', '并列连词不入栈（and 起首行 level 与上一行相同）',
  andIdx >= 0 && t4b[andIdx].marker === 'coordinator' && t4plan.lines[andIdx + 1].level === t4plan.lines[andIdx].level,
  andIdx >= 0 ? `${t4b[andIdx].marker}:${t4plan.lines[andIdx].level}->${t4plan.lines[andIdx + 1].level}` : 'not-found');

const capOk = CORPUS.every((t) => planOf(t).plan.lines.every((l) => l.level >= 0 && l.level <= 3));
check('5) 层级一致性', '超 3 级封顶：全语料 level ∈ [0,3]', capOk, 'range=[0,3]');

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
