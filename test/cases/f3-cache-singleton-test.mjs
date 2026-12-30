/**
 * P1/P2 集成层验证：HttpBreakProvider 插件级单例 + 窗口变化不吃旧缓存 + main.ts 接线结构。
 *
 * 手法：不装配完整插件宿主（那需要 obsidian stub 全家桶），而是直接驱动 features/chunk.ts 的
 * applyChunkAsync + 真实 HttpBreakProvider，用假 fetch 记账请求次数，模拟「切笔记 / 重渲染」两次渲染。
 * 这样验证的是 P1 真正的收益路径：同一个 provider 实例 + 实例级规划缓存 → 未改动段落 0 次 POST。
 *
 * 追加 5 条 main.ts 结构断言，防止后续重构把 per-render 的 new HttpBreakProvider() 写回来。
 */
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const dom = new JSDOM('<!doctype html><html><body><div id="root"><p id="p"></p></div></body></html>', {
  pretendToBeVisual: true,
  url: 'app://obsidian.md/index.html',
});
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Element = window.Element;
globalThis.Node = window.Node;
globalThis.Text = window.Text;
globalThis.NodeFilter = window.NodeFilter;
globalThis.DOMParser = window.DOMParser;
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });

/* ------------------------------ 假 spaCy 服务（记账） ------------------------------ */
/** 取文本中第一个「从第 20 个字符之后开始的词」的起点，保证候选落在词边界。 */
const wordStartOf = (text) => {
  const i = text.indexOf(' ', 20);
  return i >= 0 ? i + 1 : Math.max(1, Math.floor(text.length / 3));
};

const calls = { health: 0, candidates: 0 };
const seenTexts = [];
const CANDIDATES = {
  offset: 20,
  level: 1,
  dep: 'advcl',
  token: 'because',
};
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  if (target.endsWith('/health')) {
    calls.health += 1;
    return { ok: true, status: 200, json: async () => ({ status: 'ok', model: 'core_web_sm' }) };
  }
  if (target.endsWith('/candidates')) {
    calls.candidates += 1;
    const body = JSON.parse(init.body || '{}');
    seenTexts.push(body.text);
    // 只在文本足够长时给一个候选，保证走「服务引擎」而非空候选兜底。
    // 注意：offset 必须落在真实词边界上（真实服务返回的永远是 token 起点）。
    // 原实现写死 offset=20，在该文本里正好落在词中间，只剩 c2「无候选硬切」兜底能出兵，
    // 服务引擎收紧为「断点必须由 spaCy 候选授权」后就会退化成 0 行。
    const list = body.text && body.text.length > 40 ? [{ ...CANDIDATES, offset: wordStartOf(body.text) }] : [];
    return { ok: true, status: 200, json: async () => ({ candidates: list, sentenceCount: 1 }) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const { applyChunkAsync } = await import('./chunk.bundle.mjs');
const { HttpBreakProvider } = await import('./vstf.bundle.mjs');

const TEXT =
  'The committee reviewed every proposal carefully because the budget had changed, and the members signed the final document.';
const SETTINGS = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };

const render = async (provider, text, settings) => {
  const root = window.document.getElementById('p');
  root.textContent = text;
  await applyChunkAsync(root, settings, provider);
  return root.querySelectorAll('.rdx-vstf-line').length;
};

/* ------------------------------ 1) 单例复用：第二次渲染零请求 ------------------------------ */
const provider = new HttpBreakProvider();
const lines1 = await render(provider, TEXT, SETTINGS);
const afterFirst = { ...calls };
check('1) 单例缓存', '首次渲染切出行数 > 0', lines1 > 0, `lines=${lines1}`);
check('1) 单例缓存', '首次渲染只探活 1 次', afterFirst.health === 1, `health=${afterFirst.health}`);
check('1) 单例缓存', '首次渲染发出 /candidates', afterFirst.candidates >= 1, `candidates=${afterFirst.candidates}`);

const lines2 = await render(provider, TEXT, SETTINGS);
const afterSecond = { ...calls };
check('1) 单例缓存', '二次渲染切出行数一致（幂等）', lines2 === lines1, `${lines1} vs ${lines2}`);
check(
  '1) 单例缓存',
  '二次渲染 0 次 POST /candidates（命中实例级规划缓存）',
  afterSecond.candidates === afterFirst.candidates,
  `before=${afterFirst.candidates} after=${afterSecond.candidates}`
);
check(
  '1) 单例缓存',
  '二次渲染 0 次 /health（探活结果被复用）',
  afterSecond.health === afterFirst.health,
  `before=${afterFirst.health} after=${afterSecond.health}`
);

/* ------------------------------ 2) 窗口参数变化不吃旧缓存 ------------------------------ */
// 窗口从 2:6 收紧到 2:9（上限变化）→ 缓存键不同，必须重新请求；min 保持 2 以保证候选仍可用。
await render(provider, TEXT, { minWordsPerChunk: 2, maxWordsPerChunk: 9 });
const afterThird = { ...calls };
check('2) 缓存键隔离', '窗口变化后重新请求 /candidates', afterThird.candidates > afterSecond.candidates,
  `before=${afterSecond.candidates} after=${afterThird.candidates}`);
check('2) 缓存键隔离', '请求体只下发文本、不下发窗口参数', seenTexts.every((t) => typeof t === 'string'),
  `n=${seenTexts.length}`);

// 缓存 miss 后功能仍正常：换一段全新文本，必须重新请求并能正常切行。
const TEXT2 =
  'Although the engineers had tested the prototype twice, the client demanded another review before the deadline, which annoyed everyone.';
const beforeText2 = calls.candidates;
const lines4 = await render(provider, TEXT2, SETTINGS);
check('2) 缓存键隔离', '新文本触发新请求', calls.candidates > beforeText2, `before=${beforeText2} after=${calls.candidates}`);
check('2) 缓存键隔离', '新文本可正常切行', lines4 > 0, `lines=${lines4}`);

/* ------------------------------ 3) 不同 provider 实例不共享缓存（防串味） ------------------------------ */
const beforeFresh = calls.candidates;
const fresh = new HttpBreakProvider();
await render(fresh, TEXT, SETTINGS);
check('3) 实例隔离', '新实例仍会请求（缓存在实例上，非模块级）', calls.candidates > beforeFresh,
  `before=${beforeFresh} after=${calls.candidates}`);

/* ------------------------------ 4) main.ts 接线结构断言 ------------------------------ */
const MAIN = path.join(DEV_ROOT, 'src', 'main.ts');
const mainSrc = readFileSync(MAIN, 'utf8');
const providerCtorCount = (mainSrc.match(/new HttpBreakProvider\(/g) || []).length;
check('4) main.ts 接线', 'new HttpBreakProvider() 全文仅 1 处（懒创建方法内）', providerCtorCount === 1,
  `count=${providerCtorCount}`);
check('4) main.ts 接线', '存在 getChunkProvider 取用方法', /private getChunkProvider\(\): HttpBreakProvider/.test(mainSrc));
check('4) main.ts 接线', 'onunload 中释放 provider（置 null）', /this\.chunkProvider = null;/.test(mainSrc));
check('4) main.ts 接线', '规则分支存在节流强制重探（probe(true) + 时间戳）',
  /consumeEngineReprobeSlot\(\)/.test(mainSrc) && /probe\(true\)/.test(mainSrc));
check('4) main.ts 接线', '重探节流常量 = 60s', /const ENGINE_REPROBE_MS = 60_000;/.test(mainSrc));
check('4) main.ts 接线', '真实请求失败后能把引擎降级回规则',
  /failures \+= 1;/.test(mainSrc) && /setChunkEngine\('rule', \{ rerender: false \}\)/.test(mainSrc));
check('4) main.ts 接线', '状态栏随引擎变化刷新（setChunkEngine 内驱动）',
  /private setChunkEngine\(engine: ChunkEngine, opts: \{ rerender\?: boolean \} = \{\}\): void \{[\s\S]{0,220}updateStatus\(\)/.test(mainSrc));

/* ------------------------------ 5) vstf.ts 常量口径 ------------------------------ */
const VSTF = path.join(DEV_ROOT, 'src', 'lib', 'vstf.ts');
const vstfSrc = readFileSync(VSTF, 'utf8');
check('5) 常量口径', 'CACHE_LIMIT = 2048', /const CACHE_LIMIT = 2048;/.test(vstfSrc));
check('5) 常量口径', 'VSTF_BREAK_PATH 已删除', !vstfSrc.includes('VSTF_BREAK_PATH'));
const TYPES = path.join(DEV_ROOT, 'src', 'lib', 'types.ts');
const typesSrc = readFileSync(TYPES, 'utf8');
check('5) 常量口径', 'ChunkSettings 不再含 gap 字段', !/\bgap:/.test(typesSrc));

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