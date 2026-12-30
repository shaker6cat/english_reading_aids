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

// 原始 fetch（Node 原生），供「真实服务」段复原用（installFetch 会覆盖 globalThis.fetch）。
const REAL_FETCH = globalThis.fetch;

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/** 真实服务三态门禁的跳过记账（非 online 时由第 7 段写入）。 */
let serviceSkip = null;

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

/** 候选可自定义 dep 的 provider 桩：用于验证 spaCy 的 dep 是否真正参与层级推导。 */
const providerWithDeps = (cands) => {
  installFetch((entry) => {
    if (entry.method === 'GET') return entry.url.endsWith(VSTF_HEALTH_PATH) ? ok({ status: 'ok' }) : bad(404);
    if (entry.url.endsWith(VSTF_CANDIDATES_PATH)) {
      return ok({
        candidates: cands.map((c) => ({ offset: c.offset, level: c.level || 0, dep: c.dep, token: 'x' })),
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

  // 3.4 dep 真正参与层级：行首分词（文本判定未命中连词/关系词表）在 spaCy 给出 acl 时必须抬级，
  //     缺 dep 时则不抬级 —— 这是「层级由 spaCy 决定、而非行首词查表」的核心断言。
  const t3 = 'The palace stood on an eminence, raised about thirty paces above the surface of the lake.';
  const oRaised = offsetOf(t3, 'raised');
  const pDeps = providerWithDeps([{ offset: oRaised, dep: 'acl' }]);
  const { breaks: b3 } = await syncOk(pDeps, t3);
  const raisedBreak = b3.find((b) => b.offset === oRaised);
  const pNoDep = providerWithCandidates([oRaised]);
  const { breaks: b3n } = await syncOk(pNoDep, t3);
  const raisedNoDep = b3n.find((b) => b.offset === oRaised);
  check('3) 层级一致性', 'dep=acl 的行首分词抬一级（marker=nest）',
    !!raisedBreak && raisedBreak.marker === 'nest' && raisedBreak.level === 1,
    raisedBreak ? `${raisedBreak.marker}:${raisedBreak.level}` : 'no-break');
  check('3) 层级一致性', '无 dep 时同一位置不抬级（回退文本判定）',
    !!raisedNoDep && raisedNoDep.level === 0,
    raisedNoDep ? `${raisedNoDep.marker}:${raisedNoDep.level}` : 'no-break');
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

/* ------------------ 6) 硬断点 / 原子名词块 / 主干锚点（v0.3） ------------------ */
{
  // 桩：候选可带 hard / root，服务端还可返回 atoms。
  const providerFull = (cands, atoms = []) => {
    installFetch((entry) => {
      if (entry.method === 'GET') return entry.url.endsWith(VSTF_HEALTH_PATH) ? ok({ status: 'ok' }) : bad(404);
      if (entry.url.endsWith(VSTF_CANDIDATES_PATH)) {
        return ok({
          candidates: cands.map((c) => ({
            offset: c.offset, level: c.level || 0, dep: c.dep, token: 'x',
            hard: !!c.hard, root: !!c.root,
          })),
          sentenceCount: 1,
          atoms,
        });
      }
      return bad(404);
    });
    resetVstfServiceHealth();
    return new HttpBreakProvider('http://127.0.0.1:8765', 400);
  };

  // 6.1 分号硬断点：`of hope; who expect` 必须分成两行（分号相当于半个句号）
  const t1 = 'They pursued the phantoms of hope; who could expect that the season would return again to the valley.';
  const oWho = offsetOf(t1, 'who');
  const p1 = providerFull([
    { offset: offsetOf(t1, 'that'), dep: 'ccomp' }, // 干扰候选：窗口会优先吸它
    { offset: oWho, dep: 'punct', hard: true },
  ]);
  const { breaks: b1, err: e1 } = await syncOk(p1, t1);
  check('6) 硬断点与原子块', '分号后的关系代词被硬断行（不被词数窗口吞掉）',
    !e1 && b1.some((b) => b.offset === oWho), e1 ? String(e1) : b1.map((b) => b.offset).join(','));

  // 6.2 破折号（不带空格）硬断点：`course—whose` 之间必须能断
  const t2 = 'The father of waters begins his course—whose bounty pours down the streams of plenty for the valley.';
  const oWhose = offsetOf(t2, 'whose');
  const p2 = providerFull([{ offset: oWhose, dep: 'punct', hard: true }]);
  const { breaks: b2 } = await syncOk(p2, t2);
  check('6) 硬断点与原子块', '无空格破折号后可硬断行（course—whose）',
    b2.some((b) => b.offset === oWhose), b2.map((b) => b.offset).join(','));

  // 6.3 原子名词块：`Prince of Abyssinia` 内部不许断
  const t3 = 'He attended to the history of Rasselas, Prince of Abyssinia and to the annals of the kingdom.';
  const oOf = t3.indexOf('of Abyssinia');
  const oPrince = offsetOf(t3, 'Prince');
  const p3 = providerFull(
    [{ offset: oOf, dep: 'prep' }, { offset: oPrince, dep: 'punct' }],
    [{ start: oPrince, end: oOf + 'of Abyssinia'.length }]
  );
  const { breaks: b3 } = await syncOk(p3, t3);
  check('6) 硬断点与原子块', '原子名词块内部不断行（Prince of Abyssinia 保持完整）',
    !b3.some((b) => b.offset === oOf), b3.map((b) => b.offset).join(','));
  check('6) 硬断点与原子块', '原子名词块起点仍可断行',
    b3.some((b) => b.offset === oPrince), b3.map((b) => b.offset).join(','));

  // 6.4 主干锚点：root 候选把层级拉回 0（长句主干跳出来）
  const t4 = 'Ye who listen to the whispers of fancy, and pursue the phantoms of hope; who expect that age will perform, attend to the history of the kingdom.';
  const oAttend = offsetOf(t4, 'attend');
  const p4 = providerFull([{ offset: oAttend, dep: 'root', root: true, hard: true }]);
  const { breaks: b4 } = await syncOk(p4, t4);
  const trunk = b4.find((b) => b.offset === oAttend);
  check('6) 硬断点与原子块', '主干锚点层级回到 0（marker=trunk）',
    !!trunk && trunk.marker === 'trunk' && trunk.level === 0,
    trunk ? `${trunk.marker}:${trunk.level}` : 'no-break');
}

/* -------------------- 7) 真实服务联通（服务未启动则跳过） -------------------- */
{
  // 本段直接打真实 http://127.0.0.1:8765，验证「桩以外的真实链路」。
  //
  // 三态门禁（第三方审查 2026-12-30 P0-1 加固）：online / unreachable / timeout 必须可区分。
  // 原实现是 `if (!ready) console.log('[INFO] 跳过')` —— 服务不可达时门禁仍判 PASS，
  // 等于「删掉服务也能全绿」，跳过完全失明。现在非 online 状态一律计入 skippedAsserts，
  // 并以 exit 3（SKIP-blocking）退出，由 runner 依 --allow-service-skip 裁决是否放行。
  // 历史修复：原实现是自赋值（取当前 fetch 再赋回去），installFetch 桩从未被撤掉，
  // 本段一直在打桩，真实链路其实从未被验证过。改为从文件头保存的原始 fetch 复原。
  globalThis.fetch = REAL_FETCH;
  resetVstfServiceHealth();
  const real = new HttpBreakProvider('http://127.0.0.1:8765', 1500);

  const SERVICE_PROBE_TIMEOUT_MS = 1500;
  /** 自行探测服务状态：不依赖 HttpBreakProvider.probe（它 catch 掉一切异常，无法区分超时与拒连）。 */
  const probeServiceState = async () => {
    if (typeof REAL_FETCH !== 'function') return { state: 'unreachable', detail: 'env-no-fetch' };
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(SERVICE_PROBE_TIMEOUT_MS)
          : undefined;
      const res = await REAL_FETCH(`http://127.0.0.1:8765${VSTF_HEALTH_PATH}`, { method: 'GET', signal });
      if (!res || !res.ok) return { state: 'unreachable', detail: `health-HTTP-${res ? res.status : 'none'}` };
      const body = await res.json().catch(() => null);
      if (body && body.status === 'ok') return { state: 'online', detail: `model=${body.model || '?'}` };
      return { state: 'unreachable', detail: `health-not-ok:${JSON.stringify(body).slice(0, 60)}` };
    } catch (err) {
      const name = (err && err.name) || '';
      const code = (err && err.cause && err.cause.code) || '';
      const timeout = name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT';
      return {
        state: timeout ? 'timeout' : 'unreachable',
        detail: `${code || name || String(err).slice(0, 80)}${timeout ? `@${SERVICE_PROBE_TIMEOUT_MS}ms` : ''}`,
      };
    }
  };
  const svc = await probeServiceState();
  console.log(`SERVICE_STATE=${svc.state}`);
  console.log(`SERVICE_DETAIL=${svc.detail}`);

  /**
   * online 基线下的真实链路断言数。SKIP 时按此数记账，
   * 使「跳过」在结论行与 runner 汇总中可见（而非静默消失）。
   */
  const SERVICE_ASSERT_COUNT = 6;
  if (svc.state !== 'online') {
    serviceSkip = { state: svc.state, detail: svc.detail, skipped: SERVICE_ASSERT_COUNT };
  }
  if (svc.state === 'online') {
    const { breaks, err } = await syncOk(real, NEST_TEXT);
    check('7) 真实服务', '真实 /candidates 驱动出断点', !err && breaks.length > 0,
      err ? String(err) : `breaks=${breaks.map((b) => b.offset + ':' + b.level).join(',')}`);
    const plan = planVstfLines(NEST_TEXT, CH_SMALL, (breaks || []).map((b) => ({ offset: b.offset })));
    check('7) 真实服务', '真实候选可复现同一规划（engine=service）',
      plan.engine === 'service' && plan.lines.length === plan.breaks.length + 1,
      `engine=${plan.engine},lines=${plan.lines.length},breaks=${plan.breaks.length}`);

    // v0.4：谓词锚点兜底 + 助动词不被劈开 + 原子块与硬断点让位关系
    const fetchCand = async (text) => {
      const res = await REAL_FETCH('http://127.0.0.1:8765/candidates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      return res.json();
    };

    // 7.1 助动词 dep=aux 也要产出断点锚点（否则长宾语从句只能整行硬撑）
    const tAux = 'Many of the columns had unsuspected cavities, in which a long race of monarchs had deposited their treasures.';
    const dAux = await fetchCand(tAux);
    const oHad = tAux.indexOf('had deposited');
    const hasHadAnchor = (dAux.candidates || []).some((c) => c.offset === oHad);
    check('7) 真实服务', '助动词起点也产出断点锚点（dep=aux 不被白名单吞掉）',
      hasHadAnchor, (dAux.candidates || []).map((c) => c.offset).join(','));

    const planAux = planVstfLines(tAux, CH_SMALL, dAux.candidates, dAux.atoms);
    const lineAux = planAux.lines.map((ln) => tAux.slice(ln.from, ln.to).trim()).filter(Boolean);
    const longestAux = Math.max(...lineAux.map((b) => b.split(/\s+/).length));
    check('7) 真实服务', '长关系从句不再出现 10 词以上横屏长行',
      longestAux <= 7, `longest=${longestAux} | ${lineAux.join(' / ')}`);

    // 7.2 助动词不得落在行尾（行尾裸功能词）
    const tAuxEnd = 'Ye who listen with credulity to the whispers of fancy, and pursue with eagerness the phantoms of hope; who expect that age will perform the promises of youth.';
    const dAuxEnd = await fetchCand(tAuxEnd);
    const planAuxEnd = planVstfLines(tAuxEnd, CH_SMALL, dAuxEnd.candidates, dAuxEnd.atoms);
    const AUX_WORDS = new Set(['will', 'would', 'should', 'shall', 'can', 'could', 'may', 'might', 'must', 'had', 'has', 'have', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'to']);
    const linesAuxEnd = planAuxEnd.lines
      .map((ln) => tAuxEnd.slice(ln.from, ln.to).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const bareTail = linesAuxEnd.filter((b) => {
      const last = b.split(' ').pop().toLowerCase().replace(/[^a-z']/g, '');
      return AUX_WORDS.has(last);
    });
    check('7) 真实服务', '行尾不出现裸助动词（断点左移到助动词链起点）',
      bareTail.length === 0, bareTail.join(' / '));

    // 7.3 硬断点与原子块共存：分号断行落地，原子名词块内部被破坏数 0
    const tAtom = 'Rasselas was the fourth son of the mighty Emperor of Abyssinia, in whose dominions the father of waters begins his course.';
    const dAtom = await fetchCand(tAtom);
    const planAtom = planVstfLines(tAtom, CH_SMALL, dAtom.candidates, dAtom.atoms);
    const atomsAtom = (dAtom.atoms || []).map((a) => ({ start: a.start, end: a.end }));
    const brokeAtom = planAtom.breaks.some((b) => atomsAtom.some((a) => b.offset > a.start && b.offset < a.end));
    check('7) 真实服务', '原子名词块内部零破坏（the father of waters 等）', !brokeAtom,
      atomsAtom.map((a) => tAtom.slice(a.start, a.end)).join(' | '));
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
const skipped = serviceSkip ? serviceSkip.skipped : 0;
console.log(
  `TOTAL=${rows.length} PASS=${pass} FAIL=${fail}${skipped ? ` SKIPPED=${skipped}` : ''}`
);
// exit 3 = SKIP-blocking：用例本身通过，但真实服务未参与验证，门禁不得据此判绿。
process.exit(fail !== 0 ? 1 : skipped ? 3 : 0);
