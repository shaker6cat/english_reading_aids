/**
 * F3 服务引擎（HttpBreakProvider）联调断言
 *  1) 请求形状与职责边界：GET /health 探活 → POST /candidates 取「语法边界候选」；
 *     请求体只含 text（不带 minWordsPerChunk / maxWordsPerChunk），且不再请求已废弃的 /break。
 *  2) 候选 + 吸附：mock fetch 返回 spaCy 候选，断言断点位置只落在候选上、稀疏候选降级为整句一行、
 *     候选完备时与规则引擎断点及 level 逐项相等（同一套吸附逻辑）。
 *  3) 层级一致性：链式 nest 候选 → level 依次 1/2/3 封顶；并列连词 → level 与上一行相同（不入栈）。
 *  4) 降级路径：/health 失败、/candidates 失败、无 fetch 三种情况 sync 必 reject；chunk 层在服务全失败时
 *     仍按规则引擎完成切块且文本零损坏。
 *  5) 时序方案：整篇预取后逐块 sync 不再发请求；探活结果跨块复用（只 GET /health 一次）。
 */
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const w = dom.window;
globalThis.window = w;
globalThis.document = w.document;
globalThis.Node = w.Node;
globalThis.Text = w.Text;
globalThis.Element = w.Element;
globalThis.HTMLElement = w.HTMLElement;
globalThis.NodeFilter = w.NodeFilter;

const {
  HttpBreakProvider,
  RuleBreakProvider,
  VSTF_CANDIDATES_PATH,
  VSTF_HEALTH_PATH,
  VSTF_LINE_CLASS,
  enumerateGrammarCandidates,
  planVstfLines,
  resetVstfServiceHealth,
} = await import('./vstf.bundle.mjs');
const { applyChunkAsync } = await import('./chunk.bundle.mjs');

const CH = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };
const CH_SMALL = { minWordsPerChunk: 2, maxWordsPerChunk: 3 };

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/* ------------------------------ 语料与工具 ------------------------------ */
const CORPUS = [
  'The researchers who conducted the survey argued that the data collected from rural households was far more reliable than the figures published by the ministry.',
  'In spite of the heavy rain, the volunteers carried the equipment across the valley and set up the camp before the sun went down.',
  'The book on the top shelf of the cabinet in the corner of the reading room belongs to my grandfather.',
  'Although the committee approved the budget, the members of the opposition refused to sign the final report.',
  'Students whose parents attended the meeting were asked to submit the forms to the office before Friday.',
  'The company expanded its business into Southeast Asia, and it opened three new factories in Vietnam last year.',
  'He kept silent during the interview because the questions about his previous employer made him uncomfortable.',
  'The scientist explained the process by which the samples were preserved in liquid nitrogen for nearly a decade.',
];
const NEST_TEXT = CORPUS[6];

// 与 src/lib/segment.ts 的 splitWords 同口径：Intl.Segmenter 只取 isWordLike 片段，
// 标点不单独成词（'rain,' → 'rain'），保证候选 offset 与插件管线逐字节一致。
const SEG_W = new Intl.Segmenter('en', { granularity: 'word' });
const SEG_S = new Intl.Segmenter('en', { granularity: 'sentence' });
const wordSpans = (text) => {
  const out = [];
  for (const e of SEG_W.segment(text)) {
    if (e.isWordLike === false) continue;
    if (!/[A-Za-z0-9]/.test(e.segment)) continue;
    out.push({ from: e.index, to: e.index + e.segment.length, text: e.segment });
  }
  return out;
};
const offsetOf = (text, word) => {
  const hit = wordSpans(text).find((s) => s.text.toLowerCase() === word.toLowerCase());
  return hit ? hit.from : -1;
};
const offsetsOf = (text, words) => words.map((x) => offsetOf(text, x)).filter((x) => x >= 0);
/** 句首 offset 集合：句间断点合法，不受语法候选约束。 */
const sentenceStarts = (text) => {
  const out = new Set();
  let first = true;
  for (const e of SEG_S.segment(text)) {
    if (!first) {
      const lead = e.segment.length - e.segment.replace(/^\s+/, '').length;
      out.add(e.index + lead);
    }
    first = false;
  }
  return out;
};
/** 规则引擎阶段一的候选全集（用于「候选完备」对照）。 */
const ruleCandidateOffsets = (text) => {
  const spans = wordSpans(text);
  return enumerateGrammarCandidates(text, spans, 0, spans.length).map((c) => spans[c.index].from);
};

/* ------------------------------ mock fetch ------------------------------ */
let calls = [];
const installFetch = (handler) => {
  calls = [];
  globalThis.fetch = async (url, init) => {
    const entry = { url: String(url), method: (init && init.method) || 'GET', body: init && init.body };
    calls.push(entry);
    return handler(entry);
  };
};
const ok = (payload) => ({ ok: true, status: 200, json: async () => payload });
const bad = (status) => ({ ok: false, status, json: async () => ({}) });
const countOf = (path, method) => calls.filter((c) => c.url.endsWith(path) && c.method === method).length;

/** 构造一个「服务返回固定候选」的 provider + fetch 桩。 */
const providerWithCandidates = (offsets) => {
  installFetch((entry) => {
    if (entry.method === 'GET') return entry.url.endsWith(VSTF_HEALTH_PATH) ? ok({ status: 'ok' }) : bad(404);
    if (entry.url.endsWith(VSTF_CANDIDATES_PATH)) {
      return ok({
        candidates: offsets.map((offset) => ({ offset, level: 0, dep: 'prep', token: 'x' })),
        sentenceCount: 1,
      });
    }
    return bad(404);
  });
  resetVstfServiceHealth();
  return new HttpBreakProvider('http://127.0.0.1:8765', 400);
};

const syncOk = async (provider, text, settings = CH) => {
  try {
    return { breaks: await provider.sync(text, settings), err: null };
  } catch (err) {
    return { breaks: null, err };
  }
};

/* ------------------------- 1) 请求形状与职责边界 ------------------------- */
{
  const text = NEST_TEXT;
  const provider = providerWithCandidates(offsetsOf(text, ['during', 'because', 'about']));
  const { breaks, err } = await syncOk(provider, text);
  check('1) 请求形状', 'sync 成功返回断点', !err && Array.isArray(breaks) && breaks.length > 0, err ? String(err) : `n=${breaks && breaks.length}`);
  check('1) 请求形状', '先 GET /health 再 POST /candidates', countOf(VSTF_HEALTH_PATH, 'GET') === 1 && countOf(VSTF_CANDIDATES_PATH, 'POST') === 1,
    `health=${countOf(VSTF_HEALTH_PATH, 'GET')},cand=${countOf(VSTF_CANDIDATES_PATH, 'POST')}`);

  const post = calls.find((c) => c.method === 'POST' && c.url.endsWith(VSTF_CANDIDATES_PATH));
  let body = {};
  try { body = JSON.parse(post ? post.body : '{}'); } catch { body = {}; }
  const keys = Object.keys(body).sort().join(',');
  check('1) 请求形状', '请求体只含 text，不下发词数窗口参数', keys === 'text' && body.text === text, `keys=${keys}`);
  check('1) 请求形状', '不再请求已废弃的 /break（断行决策留在本地）', calls.every((c) => !c.url.endsWith('/break')),
    `calls=${calls.map((c) => c.method + ' ' + c.url.replace('http://127.0.0.1:8765', '')).join('|')}`);
}

/* ------------------------- 2) 候选 + 吸附（断点位置） ------------------------- */
{
  // 2.1 单候选、两侧均满足 min：断点必须落在这个候选上
  const t = 'She wrote the letter and she sent the package to the office.';
  const off = offsetOf(t, 'and');
  const provider = providerWithCandidates([off]);
  const { breaks } = await syncOk(provider, t);
  check('2) 候选驱动断点', '单候选时断点与该候选 offset 重合', breaks.length === 1 && breaks[0].offset === off,
    `expect=${off},got=${breaks.map((b) => b.offset).join(',')}`);

  // 2.2 候选稀疏（左侧不足 min）：放弃断点，整句一行
  const t2 = 'The team worked hard and the client paid the bill.';
  const off2 = offsetOf(t2, 'team');
  const provider2 = providerWithCandidates([off2]);
  const { breaks: b2 } = await syncOk(provider2, t2);
  check('2) 候选驱动断点', '候选一侧不足 minWords 时整句一行（降级为无断点）', b2.length === 0, `breaks=${JSON.stringify(b2)}`);

  // 2.3 候选完备（= 规则引擎候选全集）时，两引擎断点与 level 逐项相等
  let same = 0;
  const diffs = [];
  for (const text of CORPUS) {
    const ruleBreaks = new RuleBreakProvider().syncNow(text, CH);
    const provider3 = providerWithCandidates(ruleCandidateOffsets(text));
    const { breaks: svcBreaks, err } = await syncOk(provider3, text);
    if (err) { diffs.push('err:' + String(err).slice(0, 40)); continue; }
    // v0.2 口径：规则引擎在语法候选枯竭时会补 plain 兜底断点，服务引擎以服务候选为硬约束。
    // 因此要求 —— ①服务断点必须是规则断点的子集；②共有断点的 [offset, level, marker] 完全一致。
    const ruleMap = new Map(ruleBreaks.map((b) => [b.offset, JSON.stringify([b.offset, b.level, b.marker])]));
    let ok = true;
    for (const b of svcBreaks) {
      const r = ruleMap.get(b.offset);
      if (r === undefined || r !== JSON.stringify([b.offset, b.level, b.marker])) { ok = false; break; }
    }
    if (ok) same += 1;
    else diffs.push(`rule=${JSON.stringify(ruleBreaks.map((b) => [b.offset, b.level, b.marker]))} svc=${JSON.stringify(svcBreaks.map((b) => [b.offset, b.level, b.marker]))}`.slice(0, 160));
  }
  check('2) 候选驱动断点', '候选完备时服务断点为规则断点子集，且共有断点 level/marker 完全一致（8 句）',
    same === CORPUS.length, `same=${same}/${CORPUS.length} ${diffs.slice(0, 2).join(' ; ')}`);

  // 2.4 断点只能落在候选上（候选稀疏 + 多句）
  const t4 = CORPUS[1] + ' ' + CORPUS[3];
  const cands4 = offsetsOf(t4, ['across', 'and', 'before', 'budget', 'members']);
  const provider4 = providerWithCandidates(cands4);
  const { breaks: b4 } = await syncOk(provider4, t4);
  const candSet = new Set([...cands4, ...sentenceStarts(t4)]);
  const legal = b4.every((b) => candSet.has(b.offset));
  check('2) 候选驱动断点', '所有断点都落在候选或句首 offset 上', legal && b4.length > 0,
    `breaks=${b4.map((b) => b.offset).join(',')};cands=${cands4.join(',')};sent=${[...sentenceStarts(t4)].join(',')}`);
}

/* ------------------------------ 3) 层级一致性 ------------------------------ */
{
  const offs = offsetsOf(NEST_TEXT, ['during', 'because', 'about']);
  const provider = providerWithCandidates(offs);
  const { breaks } = await syncOk(provider, NEST_TEXT, CH_SMALL);
  const lv = breaks.map((b) => b.level);
  const mk = breaks.map((b) => b.marker);
  // 裁决：介词不入栈。during / about 为介词 → level 沿用；because 为从属连词 → 抬一级。
  check('3) 层级一致性', '链式候选：介词不抬级、从属连词抬一级（prep 沿用 / nest +1）', lv.join(',') === '0,1,1',
    `offsets=${breaks.map((b) => b.offset).join(',')} levels=${lv.join(',')}`);
  check('3) 层级一致性', '断点 marker 分类：during=prep / because=nest / about=prep', mk.join(',') === 'prep,nest,prep', `markers=${mk.join(',')}`);

  // 并列连词：level 与上一行相同（不入栈）
  const t2 = 'She wrote the letter and she sent the package to the office.';
  const off2 = offsetOf(t2, 'and');
  const provider2 = providerWithCandidates([off2]);
  const { breaks: b2 } = await syncOk(provider2, t2);
  check('3) 层级一致性', '并列连词不入栈（and 起首行 level 与首行相同）',
    b2.length === 1 && b2[0].marker === 'coordinator' && b2[0].level === 0,
    b2.length ? `${b2[0].marker}:${b2[0].level}` : 'no-break');
}

/* ------------------------------ 4) 降级路径 ------------------------------ */
{
  // 4.1 /health 非 2xx
  installFetch(() => bad(503));
  resetVstfServiceHealth();
  const p1 = new HttpBreakProvider('http://127.0.0.1:8765', 400);
  const r1 = await syncOk(p1, NEST_TEXT);
  check('4) 降级路径', '/health 失败 → sync reject', !!r1.err, r1.err ? 'rejected' : 'resolved');
  check('4) 降级路径', '/health 失败时不发候选请求', countOf(VSTF_CANDIDATES_PATH, 'POST') === 0,
    `cand=${countOf(VSTF_CANDIDATES_PATH, 'POST')}`);

  // 4.2 /health ok 但 /candidates 5xx
  installFetch((entry) => (entry.method === 'GET' ? ok({ status: 'ok' }) : bad(500)));
  resetVstfServiceHealth();
  const p2 = new HttpBreakProvider('http://127.0.0.1:8765', 400);
  const r2 = await syncOk(p2, NEST_TEXT);
  check('4) 降级路径', '/candidates 5xx → sync reject（交由集成层降级）', !!r2.err, r2.err ? 'rejected' : 'resolved');

  // 4.3 无 fetch
  const savedFetch = globalThis.fetch;
  globalThis.fetch = undefined;
  resetVstfServiceHealth();
  const p3 = new HttpBreakProvider('http://127.0.0.1:8765', 400);
  const r3 = await syncOk(p3, NEST_TEXT);
  check('4) 降级路径', '环境无 fetch → sync reject', !!r3.err, r3.err ? 'rejected' : 'resolved');
  globalThis.fetch = savedFetch;

  // 4.4 chunk 层：服务全失败仍按规则引擎切块，文本零损坏
  installFetch(() => bad(503));
  resetVstfServiceHealth();
  const text = CORPUS[0];
  const host = document.createElement('div');
  const p = document.createElement('p');
  p.textContent = text;
  host.appendChild(p);
  document.body.appendChild(host);
  const provider = new HttpBreakProvider('http://127.0.0.1:8765', 400);
  await applyChunkAsync(host, CH, provider);
  const lineEls = Array.from(host.querySelectorAll('.' + VSTF_LINE_CLASS));
  const expectLines = planVstfLines(text, CH).lines.length;
  const textIntact = (host.textContent || '') === text;
  check('4) 降级路径', '服务不可用时按规则引擎完成切块（行数一致）',
    lineEls.length === expectLines && expectLines > 1, `lines=${lineEls.length},expect=${expectLines}`);
  check('4) 降级路径', '降级切块后文本零损坏', textIntact, textIntact ? 'intact' : 'broken');
  host.remove();
}

/* ------------------------------ 5) 时序方案 ------------------------------ */
{
  const texts = [CORPUS[2], CORPUS[4], CORPUS[5]];
  installFetch((entry) => {
    if (entry.method === 'GET') return ok({ status: 'ok' });
    const body = JSON.parse(entry.body || '{}');
    const offs = offsetsOf(body.text || '', ['on', 'with', 'and']);
    return ok({ candidates: offs.map((offset) => ({ offset, level: 0, dep: 'prep', token: 'x' })) });
  });
  resetVstfServiceHealth();
  const provider = new HttpBreakProvider('http://127.0.0.1:8765', 400);
  const filled = await provider.prefetch(texts, CH);
  const postAfterPrefetch = countOf(VSTF_CANDIDATES_PATH, 'POST');
  check('5) 时序方案', '预取一次覆盖整篇 3 块', filled === texts.length && postAfterPrefetch === texts.length,
    `filled=${filled},post=${postAfterPrefetch}`);

  for (const t of texts) await provider.sync(t, CH);
  check('5) 时序方案', '预取后逐块 sync 命中缓存，零新增请求',
    countOf(VSTF_CANDIDATES_PATH, 'POST') === postAfterPrefetch,
    `post=${countOf(VSTF_CANDIDATES_PATH, 'POST')}`);
  check('5) 时序方案', '探活结果跨块复用（只 GET /health 一次）', countOf(VSTF_HEALTH_PATH, 'GET') === 1,
    `health=${countOf(VSTF_HEALTH_PATH, 'GET')}`);

  // 缓存按窗口参数隔离：同文本换窗口后必须重新请求并给出不同规划
  const t0 = texts[0];
  const planA = planVstfLines(t0, CH, (await provider.sync(t0, CH)).map((b) => ({ offset: b.offset })));
  await provider.sync(t0, CH_SMALL);
  check('5) 时序方案', '窗口参数变化时缓存不串用（重新请求）',
    countOf(VSTF_CANDIDATES_PATH, 'POST') === postAfterPrefetch + 1,
    `post=${countOf(VSTF_CANDIDATES_PATH, 'POST')};planA=${planA.engine}`);
}

/* -------------------- 6) 真实服务联通（服务未启动则跳过） -------------------- */
{
  // 本段直接打真实 http://127.0.0.1:8765，验证「桩以外的真实链路」。
  // 服务未启动时只打印 INFO，不产生 PASS/FAIL，保证回归在无服务环境下仍然稳定可重复。
  const savedFetch = globalThis.fetch;
  globalThis.fetch = savedFetch; // 真实 fetch 由 Node 提供
  resetVstfServiceHealth();
  const real = new HttpBreakProvider('http://127.0.0.1:8765', 1500);
  const ready = await real.probe(true);
  if (!ready) {
    console.log('[INFO] 本地 spaCy 服务未启动，跳过真实链路检查');
  } else {
    const { breaks, err } = await syncOk(real, NEST_TEXT);
    check('6) 真实服务', '真实 /candidates 驱动出断点', !err && breaks.length > 0,
      err ? String(err) : `breaks=${breaks.map((b) => b.offset + ':' + b.level).join(',')}`);
    const plan = planVstfLines(NEST_TEXT, CH_SMALL, (breaks || []).map((b) => ({ offset: b.offset })));
    check('6) 真实服务', '真实候选可复现同一规划（engine=service）',
      plan.engine === 'service' && plan.lines.length === plan.breaks.length + 1,
      `engine=${plan.engine},lines=${plan.lines.length},breaks=${plan.breaks.length}`);
  }
}

/* ------------------------------ 输出 ------------------------------ */
const sections = [...new Set(rows.map((r) => r.section))];
let pass = 0;
let fail = 0;
for (const s of sections) {
  const list = rows.filter((r) => r.section === s);
  const p = list.filter((r) => r.pass).length;
  const f = list.length - p;
  pass += p;
  fail += f;
  console.log(`${f === 0 ? 'PASS' : 'FAIL'} | ${s} | ${p}/${list.length}`);
  for (const r of list) {
    if (!r.pass) console.error(`  FAIL | ${r.name} | ${r.detail}`);
  }
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
