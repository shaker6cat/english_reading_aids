// F3 集成层冒烟：用 esbuild 把 src/main.ts 打成 ESM（obsidian 以最小 stub 替换），
// 在 jsdom 中验证 F5 → F3 → F4 三段落地、命令注册、开关还原与幂等。
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import fs from 'node:fs';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const OUT_FILE = path.join(DEV_ROOT, 'temp', 'f3-integration.bundle.mjs');

const STUB = `
// Obsidian 的 HTMLElement 扩展方法（toggleClass/setText/...），stub 必须补齐，
// 否则 main.ts 的 updateChunkButton 在 onload 阶段即抛 TypeError。
function __mkEl(tag) {
  const el = document.createElement(tag);
  el.toggleClass = (cls, on) => {
    const has = el.classList.contains(cls);
    const want = on === undefined ? !has : Boolean(on);
    if (want) el.classList.add(cls); else el.classList.remove(cls);
    return el;
  };
  el.addClass = (c) => { el.classList.add(c); return el; };
  el.removeClass = (c) => { el.classList.remove(c); return el; };
  el.setText = (t) => { el.textContent = t; return el; };
  el.empty = () => { el.textContent = ''; return el; };
  return el;
}
export class Notice { constructor(m) { this.message = m; } }
export class Dropdown {
  constructor() { this.value = undefined; this.cb = null; }
  addOption(v, d) { this.options = this.options || []; this.options.push([v, d]); return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Slider {
  constructor() { this.value = 0; this.cb = null; }
  setLimits(a, b, c) { this.limits = [a, b, c]; return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  setDynamicTooltip() { return this; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Toggle {
  constructor() { this.value = false; this.cb = null; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Button { setButtonText(t) { this.text = t; return this; } setCta() { return this; } onClick(cb) { this.cb = cb; return this; } }
export class Setting {
  constructor(el) { this.el = el; this.children = []; }
  setName(n) { this.name = n; return this; }
  setDesc(d) { this.desc = d; return this; }
  setHeading() { this.heading = true; return this; }
  addDropdown(cb) { const c = new Dropdown(); cb(c); this.children.push(c); return this; }
  addSlider(cb) { const c = new Slider(); cb(c); this.children.push(c); return this; }
  addToggle(cb) { const c = new Toggle(); cb(c); this.children.push(c); return this; }
  addButton(cb) { const c = new Button(); cb(c); this.children.push(c); return this; }
}
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = document.createElement('div'); }
}
// F3 改造后 main.ts 引入 MarkdownView（精读模式命令 / 阅读视图判定），stub 必须导出，
// 否则 esbuild 构建即失败（上一轮三个脚本崩溃的根因）。
export class MarkdownView {
  constructor(containerEl, file, leaf, mode) {
    this.containerEl = containerEl || null;
    this.file = file || null;
    this.leaf = leaf || null;
    this.mode = mode || 'preview';
  }
  getMode() { return this.mode; }
  static getActiveViewOfType() { return null; }
}
export class ItemView {}
export class View {}
export class TFile {}
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.stored = null; this.commands = []; }
  addSettingTab(t) { this.settingTab = t; }
  registerMarkdownPostProcessor(fn) { this.postProcessor = fn; return fn; }
  registerEvent() {}
  registerDomEvent() {}
  addCommand(c) { this.commands.push(c); return c; }
  addRibbonIcon() { return __mkEl('div'); }
  addStatusBarItem() { const el = __mkEl('div'); el.className = 'status-bar-item'; document.body.appendChild(el); return el; }
  async loadData() { return this.stored; }
  async saveData(d) { this.stored = JSON.parse(JSON.stringify(d)); }
  onload() {}
  onunload() {}
}
`;

await build({
  entryPoints: [path.join(DEV_ROOT, 'src', 'main.ts')],
  outfile: OUT_FILE,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  logLevel: 'silent',
  external: ['electron'],
  plugins: [
    {
      name: 'stub-obsidian',
      setup(b) {
        b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian-stub', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: STUB, loader: 'js' }));
      },
    },
  ],
});

const bundleSrc = fs.readFileSync(OUT_FILE, 'utf8');
const rows = [];
const check = (name, pass, detail) => {
  rows.push({ name, pass, detail: detail === undefined ? '' : String(detail) });
};

const PARAS = [
  'The committee reviewed every proposal. She then signed the final document and left.',
  'This is a well-known fact and it covers e.g. the case of Dr. Smith in 1,000 labs today',
  'Bionic reading splits words so the eye finds an anchor quickly',
];
const BASELINE_HTML = [
  '<div class="markdown-preview-view"><div class="markdown-preview-sizer">',
  ...PARAS.map(t => `<p>${t}</p>`),
  '<pre><code>const answer = 42; // keep</code></pre>',
  '</div></div>',
].join('');

const dom = new JSDOM(`<!doctype html><html><body>${BASELINE_HTML}</body></html>`, {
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
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);

const sizer = window.document.querySelector('.markdown-preview-sizer');
const baselineInner = sizer.innerHTML;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const settle = async (n = 12) => { for (let i = 0; i < n; i += 1) await sleep(15); };

check('bundle 未引入 CM6/Lezer', !['@codemirror', '@lezer'].some(k => bundleSrc.includes(k)));

const mod = await import(OUT_FILE + `?t=${Date.now()}`);
const EnglishReadingPlugin = mod.default;
const app = { workspace: { on: () => ({}) }, vault: {} };
const plugin = new EnglishReadingPlugin(app, { id: 'english-reading' });

await plugin.onload();

// 三效果全开（onload 会 loadSettings，故在其后覆盖）
plugin.settings.features = { bionic: true, chunk: true, focus: true, beeline: false, pos: false };
plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
plugin.settings.chunk = { maxWordsPerChunk: 6, minWordsPerChunk: 2 };
check('postProcessor 已注册', typeof plugin.postProcessor === 'function');
const ids = (plugin.commands || []).map(c => c.id);
check('命令含 toggle-chunk', ids.includes('toggle-chunk'), ids.join(','));
check('命令含 toggle-beeline', ids.includes('toggle-beeline'), ids.join(','));
check('命令含 toggle-pos', ids.includes('toggle-pos'), ids.join(','));
check('命令总数 = 8', ids.length === 8, ids.join(','));

const ctx = { sourcePath: 'a.md' };
// F3 改造后：F3 开关是「按笔记运行态」（chunkSession Map），不再是 settings.features.chunk。
// 测试必须走新的运行态通道，直接操作 chunkSession（TS private 仅编译期，运行时可写）。
const enableF3 = (p) => { plugin.chunkSession.set(p, true); };
const disableF3 = (p) => { plugin.chunkSession.delete(p); };
enableF3('a.md');
plugin.postProcessor(sizer, ctx);
await settle();

const preSpans = sizer.querySelectorAll('span.rdx-bio-b');
const vstfLines = sizer.querySelectorAll('p .rdx-vstf-line');
const brs = sizer.querySelectorAll('p br.rdx-br');
check('F5 前缀 span 存在', preSpans.length > 0, preSpans.length);
check('F3 阶梯行存在且位于 p 内', vstfLines.length > 0, vstfLines.length);
check('F3 阶梯行带 data-rdx-vstf-level / display:block / 无 br',
  Array.from(vstfLines).every(el => el.getAttribute('data-rdx-vstf-level') !== null &&
    /display:\s*block/.test(el.getAttribute('style') || '')) && brs.length === 0,
  `${vstfLines.length} lines / ${brs.length} br`);
check('F4 容器遮罩属性存在', sizer.getAttribute('data-rdx-dim') !== null, sizer.getAttribute('data-rdx-dim'));
check('pre/code 内无断行', sizer.querySelectorAll('pre br, code br, pre .rdx-vstf-line, code .rdx-vstf-line').length === 0);
check('textContent 与基线一致（未丢字）',
  ['The committee reviewed every proposal. She then signed the final document and left.',
    'This is a well-known fact and it covers e.g. the case of Dr. Smith in 1,000 labs today',
    'Bionic reading splits words so the eye finds an anchor quickly'].join('') ===
  Array.from(sizer.querySelectorAll('p')).map(p => p.textContent).join(''));

// 断点合法性：每行末尾非空白字符不是 . , - /（行边界 = .rdx-vstf-line 边界，替代旧的 br 边界）
// 例外：句末标点后的断行是设计允许的（句子之间必须断行），仅当 . 后接小写/数字（缩写、小数）
// 或 - 后接字母（复合词）、, 后接 3 位数字（千分位）才算「切断词」。
let badBreaks = [];
for (const p of Array.from(sizer.querySelectorAll('p'))) {
  const lines = Array.from(p.querySelectorAll(':scope > .rdx-vstf-line'));
  for (let k = 0; k < lines.length - 1; k += 1) {
    const acc = lines[k].textContent || '';
    let i = acc.length - 1;
    while (i >= 0 && /\s/.test(acc[i])) i -= 1;
    const ch = i >= 0 ? acc[i] : '';
    const next = (lines[k + 1].textContent || '').replace(/^\s+/, '')[0] || '';
    const sentenceEnd = ch === '.' && (/[A-Z0-9"“(]/.test(next) || next === '');
    if (!sentenceEnd && (/[.,/]/.test(ch) || ch === '-')) badBreaks.push(ch + '>' + next);
  }
}
check('阶梯行未切断缩写/复合词/千分位', badBreaks.length === 0, badBreaks.join('|'));

// F3 幂等：重复执行 postProcessor（同一笔记运行态）
const afterFirst = sizer.innerHTML;
plugin.postProcessor(sizer, ctx);
await settle();
check('postProcessor 重复执行后阶梯行数量不变',
  sizer.querySelectorAll('p .rdx-vstf-line').length === vstfLines.length,
  `${vstfLines.length} -> ${sizer.querySelectorAll('p .rdx-vstf-line').length}`);

// 关闭 F3（仅关闭本篇运行态），保留 F5/F4
disableF3('a.md');
plugin.postProcessor(sizer, ctx);
await settle();
check('关闭 F3 后无阶梯行/br 残留',
  sizer.querySelectorAll('p br, p .rdx-vstf-line').length === 0,
  sizer.querySelectorAll('p br, p .rdx-vstf-line').length);
check('关闭 F3 后 F5 span 仍在', sizer.querySelectorAll('span.rdx-bio-b').length === preSpans.length,
  sizer.querySelectorAll('span.rdx-bio-b').length);
check('关闭 F3 后 F4 遮罩仍在', sizer.getAttribute('data-rdx-dim') !== null);

// 全部关闭 → DOM 逐字节还原
plugin.settings.features = { bionic: false, chunk: false, focus: false, beeline: false, pos: false };
plugin.postProcessor(sizer, ctx);
await settle();
check('全关后 DOM 逐字节还原', sizer.innerHTML === baselineInner, sizer.innerHTML.slice(0, 120));
check('全关后无 rdx 残留', sizer.querySelectorAll('[data-rdx], [data-rdx-block], [data-rdx-dim]').length === 0);

// 仅 F3 开启（F5 关闭时也需正确阶梯断行）
plugin.settings.features = { bionic: false, chunk: false, focus: false, beeline: false, pos: false };
enableF3('a.md');
plugin.postProcessor(sizer, ctx);
await settle();
check('仅 F3 开启时阶梯行存在且无 F5 span',
  sizer.querySelectorAll('p .rdx-vstf-line').length > 0 && sizer.querySelectorAll('span.rdx-bio-b').length === 0,
  sizer.querySelectorAll('p .rdx-vstf-line').length);

// F2 + F3 同开：新互斥规则下 F2 不再压制 F3（F3 正交），F2 彩色 span 必须保留
plugin.settings.features = { bionic: true, chunk: false, focus: true, beeline: true, pos: false };
plugin.postProcessor(sizer, ctx);
await settle();
check('F2 开启时无 F5 前缀 span', sizer.querySelectorAll('span.rdx-bio-b').length === 0,
  sizer.querySelectorAll('span.rdx-bio-b').length);
check('F2 与 F3 同开时阶梯行与彩色 span 并存',
  sizer.querySelectorAll('p .rdx-vstf-line').length > 0 && sizer.querySelectorAll('span.rdx-bl').length > 0,
  `${sizer.querySelectorAll('p .rdx-vstf-line').length} lines / ${sizer.querySelectorAll('span.rdx-bl').length} spans`);
check('F2 开启时逐词 span 已写入', sizer.querySelectorAll('span.rdx-bl[style*="color"]').length > 0,
  sizer.querySelectorAll('span.rdx-bl').length);
check('F2 开启时 F4 遮罩属性仍在', sizer.getAttribute('data-rdx-dim') !== null);
check('F2 开启时文字未丢', Array.from(sizer.querySelectorAll('p')).map(p => p.textContent).join('') ===
  ['The committee reviewed every proposal. She then signed the final document and left.',
    'This is a well-known fact and it covers e.g. the case of Dr. Smith in 1,000 labs today',
    'Bionic reading splits words so the eye finds an anchor quickly'].join(''));
const f2Seq = Array.from(sizer.querySelectorAll('span.rdx-bl')).map(el => el.getAttribute('style'));
plugin.postProcessor(sizer, ctx);
await settle();
check('F2 重复执行幂等（主链）', JSON.stringify(f2Seq) ===
  JSON.stringify(Array.from(sizer.querySelectorAll('span.rdx-bl')).map(el => el.getAttribute('style'))));

// 关闭 F2 → 逐字节还原，并回到 F5/F3 正常生效
plugin.settings.features = { bionic: true, chunk: true, focus: true, beeline: false, pos: false };
plugin.postProcessor(sizer, ctx);
await settle();
check('关闭 F2 后无 .rdx-bl 残留', sizer.querySelectorAll('span.rdx-bl').length === 0,
  sizer.querySelectorAll('span.rdx-bl').length);
check('关闭 F2 后 F5 前缀 span 恢复', sizer.querySelectorAll('span.rdx-bio-b').length > 0);
check('关闭 F2 后 F3 阶梯行恢复', sizer.querySelectorAll('p .rdx-vstf-line').length > 0,
  sizer.querySelectorAll('p .rdx-vstf-line').length);

plugin.settings.features = { bionic: false, chunk: false, focus: false, beeline: false, pos: false };
disableF3('a.md');
plugin.postProcessor(sizer, ctx);
await settle();
check('F2 往返后全关仍逐字节还原', sizer.innerHTML === baselineInner, sizer.innerHTML.slice(0, 120));
check('F2 往返后无 style 残留', sizer.querySelectorAll('[style]').length === 0);

const pass = rows.filter(r => r.pass).length;
const fail = rows.length - pass;
for (const r of rows) if (!r.pass) console.error(`FAIL | ${r.name} | ${r.detail}`);
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
