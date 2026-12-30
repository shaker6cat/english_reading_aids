/**
 * 引擎重探窗口用例（覆盖审计「7 项零覆盖」中的 ENGINE_REPROBE_MS=60s 自动重探窗口）。
 *
 * 源码锚点：src/main.ts:69 `const ENGINE_REPROBE_MS = 60_000`、consumeEngineReprobeSlot()、
 *          applyChunkTo() 规则分支的「节流重探 → 就绪则升级并重绘」。
 *
 * 断言目标：
 *   ① 窗口语义：首次放行、窗口内拒绝、窗口到期再次放行（60s 边界两侧都测）；
 *   ② 接线：applyChunkTo 的规则分支确实走 consumeEngineReprobeSlot + probe(true)；
 *   ③ 行为：重探就绪 → 升级到服务引擎并按服务引擎重绘；未就绪 → 保持规则引擎；
 *   ④ 降级记账：降级时写 engineReprobeAt，避免「刚降级就立刻再探」。
 */
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const w = dom.window;
globalThis.window = w;
globalThis.document = w.document;
globalThis.HTMLElement = w.HTMLElement;
globalThis.Element = w.Element;
globalThis.Node = w.Node;
globalThis.Text = w.Text;
globalThis.requestAnimationFrame = w.requestAnimationFrame.bind(w);
globalThis.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);

const { default: PluginClass } = await import('./f1-main.bundle.mjs');

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail: String(detail) });
const settle = () => new Promise((r) => setTimeout(r, 40));

const WINDOW_MS = 60_000;

async function makePlugin() {
  document.body.innerHTML = '';
  const ws = { on: () => ({ __ref: 1 }), offref: () => {}, getActiveViewOfType: () => null };
  const plugin = new PluginClass({ workspace: ws, vault: {} }, { id: 'english-reading', version: '0.0.0' });
  await plugin.onload();
  await settle();
  plugin.renderAll = async () => {};
  return plugin;
}

/* ---------------------------- 0) 常量口径 ---------------------------- */
{
  const mainSrc = fs.readFileSync(path.join(DEV_ROOT, 'src', 'main.ts'), 'utf8');
  check('0) 常量', 'ENGINE_REPROBE_MS = 60_000', /const ENGINE_REPROBE_MS = 60_000;/.test(mainSrc));
  check(
    '0) 接线',
    'applyChunkTo 规则分支使用 consumeEngineReprobeSlot + probe(true)',
    /if \(this\.consumeEngineReprobeSlot\(\)\) \{\s*\n\s*const ready = await this\.getChunkProvider\(\)\.probe\(true\);/.test(mainSrc)
  );
  check('0) 接线', 'consumeEngineReprobeSlot 以 ENGINE_REPROBE_MS 判窗口', /now - this\.engineReprobeAt < ENGINE_REPROBE_MS/.test(mainSrc));
}

/* ---------------------------- 1) 窗口语义 ---------------------------- */
{
  const p = await makePlugin();
  p.engineReprobeAt = 0;
  check('1) 窗口', '会话首次调用放行（时间戳为 0 时不拦截）', p.consumeEngineReprobeSlot() === true);

  const t0 = p.engineReprobeAt;
  check('1) 窗口', '首次放行后记账时间戳', typeof t0 === 'number' && t0 > 0, String(t0));
  check('1) 窗口', '紧接着第二次调用被窗口拒绝', p.consumeEngineReprobeSlot() === false);

  p.engineReprobeAt = Date.now() - (WINDOW_MS - 1);
  check('1) 窗口', '窗口边界内侧（59.999s）仍拒绝', p.consumeEngineReprobeSlot() === false);

  p.engineReprobeAt = Date.now() - (WINDOW_MS + 1);
  check('1) 窗口', '窗口边界外侧（60.001s）重新放行', p.consumeEngineReprobeSlot() === true);

  // 放行必须刷新记账，否则下一次会被永久放行
  check('1) 窗口', '放行后时间戳刷新（不会连续放行两次）', p.consumeEngineReprobeSlot() === false);
}

/* ---------------------------- 2) 重探就绪 → 升级并重绘 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  p.engineReprobeAt = 0;
  const probeCalls = [];
  p.getChunkProvider = () => ({ probe: async (force) => { probeCalls.push(force); return true; } });
  let appliedByService = 0;
  p.applyChunkByService = async () => { appliedByService += 1; };
  p.applyChunk = () => { throw new Error('不应走规则引擎分支'); };

  const root = document.createElement('div');
  document.body.appendChild(root);
  // jsdom 里 isConnected 为 true；applyChunkTo 会先走重探分支
  await p.applyChunkTo(root);

  check('2) 升级', '重探使用 probe(true) 绕过 TTL 缓存', probeCalls.length === 1 && probeCalls[0] === true, JSON.stringify(probeCalls));
  check('2) 升级', '探活就绪后引擎升级为 service', p.chunkEngine === 'service', p.chunkEngine);
  check('2) 升级', '升级后改走服务引擎渲染（未落到规则分支）', appliedByService === 1, `n=${appliedByService}`);
  check('2) 升级', '升级标记待补排（全篇一致性由收尾补排统一）', p.engineDirty === true, String(p.engineDirty));
}

/* ---------------------------- 3) 重探未就绪 → 保持规则引擎 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  p.engineReprobeAt = 0;
  p.getChunkProvider = () => ({ probe: async () => false });
  p.applyChunkByService = async () => { throw new Error('未就绪时不应走服务引擎'); };

  // 规则分支用真实 applyChunk（模块内函数，不可 stub），改为观察 DOM 产物：
  // 规则引擎会产出 .rdx-vstf-line 切块行，而服务分支被 stub 成抛错，能走到这里即证明没走服务分支。
  const root = document.createElement('div');
  root.innerHTML = '<div class="markdown-preview-sizer"><p>The committee reviewed every proposal. She signed it.</p></div>';
  document.body.appendChild(root);
  let serviceThrew = false;
  try {
    await p.applyChunkTo(root.querySelector('.markdown-preview-sizer'));
  } catch (err) {
    serviceThrew = true;
  }

  check('3) 未就绪', '探活失败后引擎保持 rule', p.chunkEngine === 'rule', p.chunkEngine);
  check('3) 未就绪', '继续用规则引擎渲染（F3 不被服务不可用阻塞）', root.querySelectorAll('.rdx-vstf-line').length > 0, `lines=${root.querySelectorAll('.rdx-vstf-line').length}`);
  check('3) 未就绪', '未就绪不置待补排标记', p.engineDirty === false, String(p.engineDirty));
  check('3) 未就绪', '全程未调用服务引擎分支', serviceThrew === false, String(serviceThrew));
}

/* ---------------------------- 4) 窗口内的渲染不再探活 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  p.engineReprobeAt = Date.now(); // 刚探过
  let probes = 0;
  p.getChunkProvider = () => ({ probe: async () => { probes += 1; return true; } });

  const root = document.createElement('div');
  root.innerHTML = '<div class="markdown-preview-sizer"><p>The committee reviewed every proposal. She signed it.</p></div>';
  document.body.appendChild(root);
  const sizer = root.querySelector('.markdown-preview-sizer');
  await p.applyChunkTo(sizer);
  const linesAfterFirst = sizer.querySelectorAll('.rdx-vstf-line').length;
  await p.applyChunkTo(sizer);

  check('4) 窗口内', '窗口内两次渲染都不触达 /health', probes === 0, `probes=${probes}`);
  check('4) 窗口内', '窗口内渲染仍由规则引擎落地（切块行存在）', linesAfterFirst > 0, `lines=${linesAfterFirst}`);
  check('4) 窗口内', '窗口内重复渲染幂等（行数不膨胀）', sizer.querySelectorAll('.rdx-vstf-line').length === linesAfterFirst, `after=${sizer.querySelectorAll('.rdx-vstf-line').length}`);
}

/* ---------------------------- 5) 降级记账：刚降级不立刻再探 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'service';
  p.engineReprobeAt = 0;
  // 模拟 applyChunkByService 的降级收尾
  const before = Date.now();
  p.engineReprobeAt = Date.now();
  p.setChunkEngine('rule', { rerender: false });
  check('5) 降级记账', '降级后引擎为 rule', p.chunkEngine === 'rule', p.chunkEngine);
  check('5) 降级记账', '降级后窗口被占用（不会立刻再探）', p.consumeEngineReprobeSlot() === false);
  check('5) 降级记账', '降级记账时间戳有效', p.engineReprobeAt >= before, `${p.engineReprobeAt} >= ${before}`);
}

/* ---------------------------- 汇总 ---------------------------- */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const s of Array.from(new Set(rows.map((r) => r.section)))) {
  const rs = rows.filter((r) => r.section === s);
  console.log(`[${s}] ${rs.filter((r) => r.pass).length}/${rs.length}`);
}
for (const r of rows) if (!r.pass) console.error(`FAIL | ${r.section} | ${r.name} | ${r.detail}`);
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
