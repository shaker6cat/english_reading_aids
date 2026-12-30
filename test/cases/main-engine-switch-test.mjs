/**
 * F3 引擎切换一致性用例（真机缺陷 P3：状态栏显示规则引擎、画面却是服务引擎产物）。
 *
 * 源码锚点：src/main.ts setChunkEngine() / flushEngineDirty()
 *   - 引擎真实变化 → 状态栏 + 按钮 + 画面重排三者必须同口径；
 *   - 渲染链路内部切换（applyChunkTo 升级 / applyChunkByService 降级）不能就地 refresh，
 *     只置 engineDirty，由 renderAll / renderNote 收尾补排。
 *
 * 断言分三类：
 *   ① 行为：切换是否真的驱动重排、重排是否用新引擎、幂等性、收尾补排；
 *   ② 一致：切换瞬间状态栏先行、渲染完成后状态栏与最近一次渲染引擎一致（无长期错位）；
 *   ③ 锚点：渲染链路两个内部切换点带 rerender:false、两处收尾调用 flushEngineDirty、
 *      reprobe 不再依赖调用方手动 refresh（P3 用户路径）。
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
const settle = () => new Promise((r) => setTimeout(r, 60));

function makeHost() {
  const ws = {
    on: () => ({ __ref: 1 }),
    offref: () => {},
    getActiveViewOfType: () => null,
  };
  return { app: { workspace: ws, vault: {} } };
}

async function makePlugin() {
  document.body.innerHTML = '';
  const plugin = new PluginClass(makeHost().app, { id: 'english-reading', version: '0.0.0' });
  await plugin.onload();
  await settle();
  // 真实 renderAll 仍执行（teardown/render/flush 全套），只是在入口记录「本次用的引擎」。
  plugin.__renders = [];
  const orig = plugin.renderAll.bind(plugin);
  plugin.renderAll = async () => {
    plugin.__renders.push(plugin.chunkEngine);
    return orig();
  };
  return plugin;
}

const engineLabel = (p) => (p.statusEl?.textContent || '');

/* ---------------------------- ① 切换驱动重排 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  // 按钮的引擎口径只在阅读视图下展示（编辑视图为「仅阅读视图可用」禁用提示），
  // 这里临时给一个阅读视图，使引擎文案可被断言。
  p.app.workspace.getActiveViewOfType = (ctor) => {
    const v = new ctor();
    v.file = { path: 'note.md' };
    v.mode = 'preview';
    return v;
  };
  p.__renders.length = 0;

  p.setChunkEngine('service');
  const statusRightAfter = engineLabel(p);
  check('1) 切换驱动重排', '切换瞬间状态栏已显示「引擎：服务」', statusRightAfter.includes('｜引擎：服务'), statusRightAfter);
  check(
    '1) 切换驱动重排',
    '切换瞬间按钮提示同步（title 含引擎口径）',
    typeof p.chunkBtnEl?.title === 'string' && p.chunkBtnEl.title.includes('服务'),
    p.chunkBtnEl?.title
  );

  await settle();
  check('1) 切换驱动重排', '引擎变化触发整篇重排恰好一次', p.__renders.length === 1, `n=${p.__renders.length}`);
  check('1) 切换驱动重排', '重排使用新引擎（不是旧引擎的残留产物）', p.__renders[0] === 'service', `renders=${p.__renders.join(',')}`);

  // 幂等：同引擎重复设置不得抖动重排
  p.__renders.length = 0;
  p.setChunkEngine('service');
  await settle();
  check('1) 切换驱动重排', '同引擎重复设置不触发重排（幂等，避免抖动）', p.__renders.length === 0, `n=${p.__renders.length}`);
  check('1) 切换驱动重排', '同引擎重复设置仍刷新 UI（文档契约）', engineLabel(p).includes('｜引擎：服务'), engineLabel(p));
}

/* ---------------------------- ② 收尾补排（渲染链路内部切换） ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'service';
  await settle();
  p.__renders.length = 0;

  // 模拟 applyChunkByService 的降级调用形态
  p.setChunkEngine('rule', { rerender: false });
  await settle();
  check('2) 收尾补排', '内部切换不就地重排（避免与在途渲染互撕）', p.__renders.length === 0, `n=${p.__renders.length}`);
  check('2) 收尾补排', '内部切换置位待补排标记', p.engineDirty === true, String(p.engineDirty));
  check('2) 收尾补排', '内部切换后状态栏已同步为规则', engineLabel(p).includes('｜引擎：规则'), engineLabel(p));

  await p.renderAll();
  check('2) 收尾补排', 'renderAll 收尾后待补排标记被清除', p.engineDirty === false, String(p.engineDirty));
  check('2) 收尾补排', 'renderAll 收尾补排用新引擎（规则）', p.__renders[p.__renders.length - 1] === 'rule', p.__renders.join(','));
  await settle();
  check('2) 收尾补排', '补排不会无限递归（最终稳定在 2 次渲染）', p.__renders.length === 2, p.__renders.join(','));
}

/* ---------------------------- ③ 一致：无长期错位 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  await settle();
  p.__renders.length = 0;

  p.setChunkEngine('service');
  await settle();
  const lastEngine = p.__renders[p.__renders.length - 1];
  check('3) 一致', '渲染完成后：最近一次渲染引擎 = 服务', lastEngine === 'service', `last=${lastEngine}`);
  check('3) 一致', '渲染完成后：状态栏口径 = 服务（与画面一致）', engineLabel(p).includes('｜引擎：服务'), engineLabel(p));
  check(
    '3) 一致',
    '不存在「状态栏=规则 / 画面=服务」的长期错位',
    engineLabel(p).includes('｜引擎：规则') === false && lastEngine === 'service'
  );

  // 反向：降级后同样一致
  p.setChunkEngine('rule');
  await settle();
  const lastEngine2 = p.__renders[p.__renders.length - 1];
  check('3) 一致', '降级后：最近一次渲染引擎 = 规则', lastEngine2 === 'rule', `last=${lastEngine2}`);
  check('3) 一致', '降级后：状态栏口径 = 规则（与画面一致）', engineLabel(p).includes('｜引擎：规则'), engineLabel(p));
}

/* ---------------------------- ④ P3 用户路径：reprobe 自动重排 ---------------------------- */
{
  const p = await makePlugin();
  p.chunkEngine = 'rule';
  p.chunkSession.set('note.md', true);
  p.focusReprobeAt = 0;
  p.getChunkProvider = () => ({ probe: async () => true });
  p.__renders.length = 0;

  await p.reprobeEngineOnActivate();
  await settle();
  check('4) reprobe 路径', '服务就绪后升级到服务引擎', p.chunkEngine === 'service', p.chunkEngine);
  check('4) reprobe 路径', '升级后由 setChunkEngine 自动触发重排（不再依赖调用方手写 refresh）', p.__renders.length >= 1, `n=${p.__renders.length}`);
  check('4) reprobe 路径', '自动重排使用服务引擎', p.__renders[p.__renders.length - 1] === 'service', p.__renders.join(','));
  check('4) reprobe 路径', '升级后状态栏口径同步', engineLabel(p).includes('｜引擎：服务'), engineLabel(p));
}

/* ---------------------------- ⑤ 源码锚点契约 ---------------------------- */
{
  const mainSrc = fs.readFileSync(path.join(DEV_ROOT, 'src', 'main.ts'), 'utf8');

  check(
    '5) 源码锚点',
    'setChunkEngine 在引擎变化时自行驱动重排（refresh 在函数体内）',
    /private setChunkEngine\([\s\S]{0,900}?if \(!changed\) return;[\s\S]{0,300}?this\.refresh\(\);[\s\S]{0,80}?\n  \}/.test(mainSrc)
  );
  check(
    '5) 源码锚点',
    '升级点（applyChunkTo）传 rerender:false',
    /setChunkEngine\('service', \{ rerender: false \}\)/.test(mainSrc)
  );
  check(
    '5) 源码锚点',
    '降级点（applyChunkByService）传 rerender:false',
    /setChunkEngine\('rule', \{ rerender: false \}\)/.test(mainSrc)
  );
  check(
    '5) 源码锚点',
    'renderAll 收尾调用 flushEngineDirty',
    /private async renderAll\(\): Promise<void> \{[\s\S]*?this\.flushEngineDirty\(\);\n  \}/.test(mainSrc)
  );
  check(
    '5) 源码锚点',
    'renderNote 收尾调用 flushEngineDirty',
    /private async renderNote\(sourcePath: string\): Promise<void> \{[\s\S]*?this\.flushEngineDirty\(\);\n  \}/.test(mainSrc)
  );
  check(
    '5) 源码锚点',
    'onunload 中 engineDirty 复位（卸载后不再排程）',
    /this\.engineDirty = false;/.test(mainSrc)
  );
  check('5) 源码锚点', '存在 flushEngineDirty 定义', /private flushEngineDirty\(\): void \{/.test(mainSrc));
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
