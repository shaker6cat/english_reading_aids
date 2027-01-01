/**
 * F3 服务模式 v3 结构契约验收（S11 的 T1 用例）。
 *
 * 与 f3-service-gold-test.mjs 的分工：那个用例守「语言学正确性」（人工金标、
 * 权威层级、回归保护）；本用例守**契约信息量与结构判别力** ——
 * 真 subtree 区间、连续 score、levelRole、doc.sents 句界、/config 与 /health 状态，
 * 以及两级断点（sense / layout）不污染阶梯。断言口径全部可量化，非快照回填。
 */
import { planVstfLines } from './vstf.bundle.mjs';
import { GOLD_BLOCKS, GOLD_TEXT, BARE_TAIL } from './f3-gold-standard.mjs';

const CH = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };
const BASE = 'http://127.0.0.1:8765';
const ROLES = new Set(['clause', 'trunk', 'inherit']);
const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

let serviceState = 'unreachable';
let health = null;
let config = null;
try {
  const ctl = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(1500) : undefined;
  const res = await fetch(`${BASE}/health`, { method: 'GET', signal: ctl });
  health = await res.json().catch(() => null);
  serviceState = res.ok && health && health.status === 'ok' ? 'online' : 'unreachable';
  if (serviceState === 'online') {
    config = await (await fetch(`${BASE}/config`, { signal: ctl })).json().catch(() => null);
  }
} catch { serviceState = 'unreachable'; }
console.log(`SERVICE_STATE=${serviceState}`);

const ASSERT_COUNT = 12;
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

const data = [];
for (let i = 0; i < GOLD_TEXT.length; i += 1) {
  const text = GOLD_TEXT[i];
  const d = await fetchCand(text);
  const plan = planVstfLines(text, CH, d.candidates, d.atoms);
  data.push({ text, d, plan });
}

/* ---------------- 1) 契约状态 ---------------- */
check('契约', '/health 暴露 v3 契约版本与配置版本',
  health.contract === 'v3' && typeof health.configVersion === 'string' && health.configVersion.length > 0,
  `contract=${health.contract} configVersion=${health.configVersion} model=${health.model}`);
check('契约', '/config 暴露可热更新打分权重与语义阈值',
  config && typeof config.version === 'string' && typeof config.senseThreshold === 'number'
    && config.score && typeof config.score.kind === 'object',
  `version=${config?.version} senseThreshold=${config?.senseThreshold}`);

/* ---------------- 2) v3 候选字段 ---------------- */
const allCands = data.flatMap((x) => x.d.candidates);
let badField = 0;
for (const c of allCands) {
  const consOk = Array.isArray(c.constituent) && c.constituent.length === 2
    && c.constituent[0] >= 0 && c.constituent[1] > c.constituent[0];
  if (!(typeof c.score === 'number' && c.score >= 0 && c.score <= 1)
    || !consOk || !(typeof c.spanWords === 'number' && c.spanWords >= 0)
    || !ROLES.has(c.levelRole)) badField += 1;
}
check('契约', `全部 ${allCands.length} 个候选含合法 score / constituent / spanWords / levelRole`,
  badField === 0, `badField=${badField}`);
const metaOk = data.every((x) => x.d.meta && x.d.meta.contract === 'v3'
  && x.d.meta.candidateCount === x.d.candidates.length
  && Array.isArray(x.d.sentences) && x.d.sentences.length === x.d.sentenceCount);
check('契约', 'meta 与 sentences 使用 doc.sents 真实句界（非标点正则）',
  metaOk, `sentenceCount=${data.reduce((s, x) => s + x.d.sentenceCount, 0)}`);

/* ---------------- 3) 结构判别力 ---------------- */
const goldByBlock = new Map(GOLD_BLOCKS.map((b, i) => [i + 1, new Set(b.bounds.map((x) => x[0]))]));
const pos = [], neg = [];
for (let i = 0; i < data.length; i += 1) {
  const g = goldByBlock.get(i + 1);
  for (const c of data[i].d.candidates) (g.has(c.offset) ? pos : neg).push(c.score);
}
const auc = pos.reduce((s, p) => s + neg.reduce((t, n) => t + (p > n ? 1 : p === n ? 0.5 : 0), 0), 0) / (pos.length * neg.length);
check('判别力', `连续 score 对人工金标边界的 AUC >= 0.85（${auc.toFixed(3)}）`,
  auc >= 0.85, `pos=${pos.length} neg=${neg.length} auc=${auc.toFixed(4)}`);
const roleCount = { clause: 0, trunk: 0, inherit: 0 };
for (const c of allCands) roleCount[c.levelRole] = (roleCount[c.levelRole] || 0) + 1;
check('结构', 'levelRole 以 inherit 为主且 clause / trunk 均存在',
  roleCount.inherit > allCands.length / 2 && roleCount.clause > 0 && roleCount.trunk > 0,
  JSON.stringify(roleCount));
const consStarts = new Set(allCands.map((c) => c.constituent[0]));
let goldOnConstituent = 0;
for (const b of GOLD_BLOCKS) for (const [off] of b.bounds) if (consStarts.has(off)) goldOnConstituent += 1;
check('结构', `真 subtree 成分区间覆盖 >= 90% 金标边界（${goldOnConstituent}/61）`,
  goldOnConstituent / 61 >= 0.90, `covered=${goldOnConstituent}`);

/* ---------------- 4) 效果与阅读体验 ---------------- */
let tp = 0, fn = 0, longest = 0, under2 = 0, bareTail = 0, textBroken = 0;
let leveledHit = 0, leveledTotal = 0, pollution = 0, layoutCount = 0, senseCount = 0;
for (let i = 0; i < data.length; i += 1) {
  const x = data[i];
  const bs = new Set(x.plan.breaks.map((b) => b.offset));
  for (const [off, lv] of GOLD_BLOCKS[i].bounds) {
    if (bs.has(off)) tp += 1; else fn += 1;
    if (lv !== null) {
      leveledTotal += 1;
      const b = x.plan.breaks.find((y) => y.offset === off);
      if (b && b.level === lv) leveledHit += 1;
    }
  }
  let prev = 0;
  for (const b of x.plan.breaks) {
    if (b.type === 'sense') senseCount += 1;
    if (b.type === 'layout') {
      layoutCount += 1;
      if (b.marker !== 'sentence' && b.level !== prev) pollution += 1;
    }
    prev = b.level;
  }
  if (x.plan.lines.map((ln) => x.text.slice(ln.from, ln.to)).join('') !== x.text) textBroken += 1;
  const lines = x.plan.lines.map((ln) => x.text.slice(ln.from, ln.to).replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (let li = 0; li < lines.length; li += 1) {
    const s = lines[li];
    const words = s.split(' ');
    longest = Math.max(longest, words.length);
    // 1 词行：只有「先行词单列」不算碎片 —— 单个名词/代词后紧跟关系词
    // （`Students / who wish ... / must complete ...`、`Ye / who listen ...`）
    // 是呈现「主语 + 定语从句 + 谓语」骨架的标准排法（S16）。
    if (words.length < 2) {
      const head = words[0].toLowerCase().replace(/[^a-z']/g, '');
      const nextFirst = (lines[li + 1] || '').split(' ')[0].toLowerCase();
      const antecedent = words.length === 1 && !BARE_TAIL.has(head) && /^(who|whom|whose|which|that)$/.test(nextFirst);
      if (!antecedent) under2 += 1;
    }
    if (!/[.!?…]["'”’)\]]*$/.test(s)) {
      const tail = words[words.length - 1].toLowerCase().replace(/[^a-z']/g, '');
      if (BARE_TAIL.has(tail)) bareTail += 1;
    }
  }
}
check('效果', `金标边界召回 >= 0.984（${tp}/61，漏 ${fn}）`, tp >= 60, `tp=${tp} fn=${fn} recall=${(tp / 61).toFixed(4)}`);
const anchorHit = data[2].plan.breaks.some((b) => b.offset === 157);
check('效果', '语义锚点不被词数节奏吞掉（B3 who stayed behind @157 必断）',
  anchorHit, `anchorHit=${anchorHit}`);
check('效果', `语言学标注层级一致（${leveledHit}/${leveledTotal}）`, leveledHit === leveledTotal,
  `${leveledHit}/${leveledTotal}`);
check('效果', `两级断点：layout 不污染阶梯（污染 ${pollution} / ${layoutCount}，sense ${senseCount}）`,
  pollution === 0 && layoutCount > 0 && senseCount > 0, `pollution=${pollution}`);
check('体验', `行长 <= 8（实际 ${longest}）、0 碎片行、0 裸功能词行尾、文本无损`,
  longest <= 8 && under2 === 0 && bareTail === 0 && textBroken === 0,
  `longest=${longest} under2=${under2} bareTail=${bareTail} textBroken=${textBroken}`);

/* ------------------------------ 输出 ------------------------------ */
const sections = [...new Set(rows.map((r) => r.section))];
let pass = 0, fail = 0;
for (const s of sections) {
  const list = rows.filter((r) => r.section === s);
  const p = list.filter((r) => r.pass).length;
  const f = list.length - p;
  pass += p; fail += f;
  console.log(`${f === 0 ? 'PASS' : 'FAIL'} | ${s} | ${p}/${list.length}`);
  for (const r of list) if (!r.pass) console.error(`  FAIL | ${r.name} | ${r.detail}`);
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail !== 0 ? 1 : 0);
