/**
 * F3 服务模式**人工金标验收**（架构修复 S10 的 T1 用例）。
 *
 * 与 f3-break-snapshot-test.mjs 的区别：那个用例的快照由实现输出回填，
 * 断言的是「不漂移」；本用例的期望来自 f3-gold-standard.mjs 的语言学标注，
 * 断言的是「正确性」，用 P/R/F1 而非快照一致性验收，并直接把用户截图的
 * 压力语料（english-reading-visual-test.md 7 节）纳入门禁。
 *
 * 走**生产链路**：真实 /candidates → planVstfLines(text, settings, candidates, atoms)，
 * 与 HttpBreakProvider.sync / prefetch 内部完全一致（不再像 temp/f3eval/eval.mjs
 * 那样把最终 breaks 当候选再规划一次）。
 */
import { planVstfLines } from './vstf.bundle.mjs';
import { GOLD_BLOCKS, GOLD_TEXT, BARE_TAIL } from './f3-gold-standard.mjs';

const CH = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };
const BASE = 'http://127.0.0.1:8765';

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/** 真实服务三态：非 online 时用例退出 3，由 runner 阻断（除非显式授权）。 */
let serviceState = 'unreachable';
try {
  const ctl = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(1500) : undefined;
  const res = await fetch(`${BASE}/health`, { method: 'GET', signal: ctl });
  const body = await res.json().catch(() => null);
  serviceState = res.ok && body && body.status === 'ok' ? 'online' : 'unreachable';
} catch {
  serviceState = 'unreachable';
}
console.log(`SERVICE_STATE=${serviceState}`);

const ASSERT_COUNT = 13;
if (serviceState !== 'online') {
  console.log(`SKIPPED=${ASSERT_COUNT}`);
  console.log(`TOTAL=0 PASS=0 FAIL=0 SKIPPED=${ASSERT_COUNT}`);
  process.exit(3);
}

const fetchCand = async (text) => {
  const res = await fetch(`${BASE}/candidates`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  });
  return res.json();
};

/* ---------------- 采集生产链路结果 ---------------- */
const data = [];
for (let i = 0; i < GOLD_TEXT.length; i += 1) {
  const text = GOLD_TEXT[i];
  const d = await fetchCand(text);
  const plan = planVstfLines(text, CH, d.candidates, d.atoms);
  data.push({ text, d, plan });
}

const allBounds = GOLD_BLOCKS.flatMap((b) => b.bounds.map((x) => ({ block: b.id, offset: x[0], level: x[1], why: x[2] })));
/** offset 是**块内**偏移，必须按块比对，否则不同块的相同 offset 会串。 */
const hit = (item) => {
  const i = GOLD_BLOCKS.findIndex((b) => b.id === item.block);
  return i >= 0 && data[i].plan.breaks.some((b) => b.offset === item.offset);
};
const recallOf = (fn) => {
  const got = allBounds.filter(fn).length;
  const yes = allBounds.filter((g) => fn(g) && hit(g)).length;
  return { yes, got, rate: got ? yes / got : 0 };
};

/* ---------------- 1) 金标自洽与 v2 契约 ---------------- */
check('金标', `人工金标共 ${allBounds.length} 个语言学边界，覆盖 ${GOLD_BLOCKS.length} 个压力块`,
  allBounds.length === 61 && GOLD_BLOCKS.length === 7 && GOLD_TEXT.length === 7,
  `bounds=${allBounds.length},blocks=${GOLD_BLOCKS.length}`);
const v2 = data.every((x) => x.d.candidates.length > 0 && x.d.candidates.every(
  (c) => typeof c.kind === 'string' && typeof c.strength === 'number' && Array.isArray(c.span)
));
check('金标', '服务端 v2 契约生效（每个候选带 span/kind/strength），且规划器 engine=service',
  v2 && data.every((x) => x.plan.engine === 'service'),
  `v2=${v2},engines=${data.map((x) => x.plan.engine).join(',')}`);

/* ---------------- 2) 边界召回（核心正确性指标） ---------------- */
const servR = recallOf(() => true);
check('召回', `服务引擎金标边界召回 >= 0.80（实际 ${servR.rate.toFixed(3)}）`,
  servR.rate >= 0.80, `${servR.yes}/${servR.got}`);

const ruleBreaks = GOLD_TEXT.map((t) => new Set(planVstfLines(t, CH).breaks.map((b) => b.offset)));
let ruleYes = 0;
for (let i = 0; i < GOLD_TEXT.length; i += 1) {
  const s = ruleBreaks[i];
  for (const g of GOLD_BLOCKS[i].bounds) if (s.has(g[0])) ruleYes += 1;
}
const ruleR = ruleYes / allBounds.length;
check('召回', `服务引擎召回显著高于规则引擎（差值 >= 0.10）`,
  servR.rate - ruleR >= 0.10, `service=${servR.rate.toFixed(3)} rule=${ruleR.toFixed(3)} delta=${(servR.rate - ruleR).toFixed(3)}`);

/* ---------------- 3) 第一节嵌套定语从句链（用户截图） ---------------- */
const b1 = data[0];
const b1Levels = [14, 31, 58, 85].map((o) => b1.plan.breaks.find((b) => b.offset === o)?.level);
check('截图复现', '第一节复现 L1/L2/L3/L0 阶梯（who/that/which/published）',
  JSON.stringify(b1Levels) === '[1,2,3,0]', JSON.stringify(b1Levels));
const b1Second = [121, 144, 168, 193].map((o) => b1.plan.breaks.find((b) => b.offset === o)?.level);
check('截图复现', '第一节第二句同构复现 L1/L2/L3/L0',
  JSON.stringify(b1Second) === '[1,2,3,0]', JSON.stringify(b1Second));
const trunks = [85, 193, 476].map((o) => b1.plan.breaks.find((b) => b.offset === o)?.level);
check('截图复现', '三处主句主干（published/announced/were）层级全部回落 0',
  trunks.every((x) => x === 0), JSON.stringify(trunks));

/* 标注了 level 的金标项逐项核对 */
const leveled = allBounds.filter((g) => g.level !== null);
const leveledHit = leveled.filter((g) => {
  const b = b1.plan.breaks.find((x) => x.offset === g.offset);
  return b && b.level === g.level;
});
check('层级', `语言学标注层级的金标项一致率 >= 0.85（${leveledHit.length}/${leveled.length}）`,
  leveledHit.length / leveled.length >= 0.85, `${leveledHit.length}/${leveled.length}`);

/* ---------------- 4) 权威层级 + v3 两级断点 ---------------- */
let senseCount = 0;
let senseMatch = 0;
let hasFall = false;
let layoutCount = 0;
let pollution = 0;
for (const x of data) {
  const byOff = new Map(x.d.candidates.map((c) => [c.offset, c]));
  let prev = 0;
  for (const b of x.plan.breaks) {
    const c = byOff.get(b.offset);
    // v3：只有 sense（语义断点）才采信服务端权威 level；layout 断点刻意继承上一行，
    // 因此「全部断点 vs 服务端 level 一致率」不再是有效口径。
    if (b.type === 'sense' && c) {
      senseCount += 1;
      if (c.level === b.level) senseMatch += 1;
    }
    if (b.type === 'layout') {
      layoutCount += 1;
      if (b.marker !== 'sentence' && b.level !== prev) pollution += 1;
    }
    if (b.level < prev) hasFall = true;
    prev = b.level;
  }
}
check('层级', `sense 断点层级与服务端权威 level 一致率 >= 0.90（${senseMatch}/${senseCount}）`,
  senseMatch / senseCount >= 0.90, `${senseMatch}/${senseCount}=${(senseMatch / senseCount * 100).toFixed(1)}%`);
check('层级', '层级可随成分结束回落（不再只增不减的单调栈深）', hasFall, `hasFall=${hasFall}`);
check('两级断点', `layout 版式断点不抬升层级（阶梯污染 ${pollution}/${layoutCount}）`,
  pollution === 0 && layoutCount > 0, `pollution=${pollution}/layout=${layoutCount}`);

/* ---------------- 5) 回归保护 ---------------- */
let longest = 0;
let bareTail = 0;
let atomBroken = 0;
let textBroken = 0;
for (const x of data) {
  const joined = x.plan.lines.map((ln) => x.text.slice(ln.from, ln.to)).join('');
  if (joined !== x.text) textBroken += 1;
  for (const ln of x.plan.lines) {
    const s = x.text.slice(ln.from, ln.to).replace(/\s+/g, ' ').trim();
    if (!s) continue;
    const words = s.split(' ');
    longest = Math.max(longest, words.length);
    // 句子自然收尾（. ! ?）不算「裸功能词悬空」：`in May.` 的 May 是月份名词，
    // 不能因为与情态动词 may 同形就记成缺陷。
    const sentenceFinal = /[.!?…]["'”’)\]]*$/.test(s);
    const tail = words[words.length - 1].toLowerCase().replace(/[^a-z']/g, '');
    if (!sentenceFinal && BARE_TAIL.has(tail)) bareTail += 1;
  }
  for (const b of x.plan.breaks) {
    if ((x.d.atoms || []).some((a) => b.offset > a.start && b.offset < a.end)) atomBroken += 1;
  }
}
check('回归', `无超过 2×max（12 词）的横屏长行（最长 ${longest} 词）`, longest <= 12, `longest=${longest}`);
check('回归', '行尾裸功能词 0、原子名词块内部破坏 0、切分文本零损坏',
  bareTail === 0 && atomBroken === 0 && textBroken === 0,
  `bareTail=${bareTail},atomBroken=${atomBroken},textBroken=${textBroken}`);

/* ---------------- 输出 ---------------- */
const sections = [...new Set(rows.map((r) => r.section))];
let pass = 0;
let fail = 0;
for (const s of sections) {
  const list = rows.filter((r) => r.section === s);
  const p = list.filter((r) => r.pass).length;
  pass += p;
  fail += list.length - p;
  console.log(`${list.length === p ? 'PASS' : 'FAIL'} | ${s} | ${p}/${list.length}`);
  for (const r of list) if (!r.pass) console.error(`  FAIL | ${r.name} | ${r.detail}`);
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
