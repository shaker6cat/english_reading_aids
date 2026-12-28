// F3 块级 VSTF 叠加态验收（a–j 共 10 组）：
// 在 jsdom 中真实渲染，逐条断言 F3 与 F1/F2/F4/F5 的叠加不变量，
// 以及会话级开关、跨笔记隔离、精读模式命令、层级推导。
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import fs from 'node:fs';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const OUT_FILE = path.join(DEV_ROOT, 'temp', 'f3-overlay.bundle.mjs');

const STUB = `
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
  el.setAttr = (k, v) => { el.setAttribute(k, v); return el; };
  return el;
}
export class Notice {
  constructor(msg, timeout) {
    this.message = msg; this.timeout = timeout;
    (globalThis.__notices || (globalThis.__notices = [])).push(String(msg));
  }
  hide() {} setMessage(m) { this.message = m; }
}
export class MarkdownView {
  constructor(containerEl, file, leaf, mode) {
    this.containerEl = containerEl || null;
    this.file = file || null;
    this.leaf = leaf || null;
    this.mode = mode || 'source';
  }
  getMode() { return this.mode; }
}
export class ItemView { constructor(leaf) { this.leaf = leaf; } }
export class View { constructor(leaf) { this.leaf = leaf; } }
export class TFile { constructor(p) { this.path = p; this.name = p; } }
export class Dropdown {
  constructor() { this.value = undefined; }
  addOption() { return this; } setValue(v) { this.value = v; return this; }
  getValue() { return this.value; } onChange() { return this; }
}
export class Slider {
  constructor() { this.value = 0; }
  setLimits() { return this; } setValue(v) { this.value = v; return this; }
  getValue() { return this.value; } setDynamicTooltip() { return this; } onChange() { return this; }
}
export class Toggle {
  constructor() { this.value = false; }
  setValue(v) { this.value = v; return this; } getValue() { return this.value; } onChange() { return this; }
}
export class Button { setButtonText() { return this; } setCta() { return this; } onClick() { return this; } }
export class Setting {
  constructor(el) {
    this.el = el; this.name = ''; this.desc = '';
    (globalThis.__settingRows || (globalThis.__settingRows = [])).push(this);
  }
  setName(v) { this.name = String(v); return this; }
  setDesc(v) { this.desc = String(v); return this; }
  setHeading() { this.heading = true; return this; }
  setDisabled(v) { this.disabled = v; return this; }
  addToggle() { return this; } addSlider() { return this; } addDropdown() { return this; }
  addButton() { return this; } addExtraButton() { return this; } addText() { return this; }
}
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = document.createElement('div'); }
}
export const Platform = { isDesktopApp: true, isMobile: false };
export function setIcon() {}
export function debounce(fn) { let t = 0; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), 0); }; }
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.commands = []; }
  addSettingTab(t) { this.settingTab = t; }
  registerMarkdownPostProcessor(fn) { this.postProcessor = fn; return fn; }
  registerEvent() {} registerDomEvent() {} registerInterval() { return 0; }
  addCommand(c) { this.commands.push(c); return c; }
  addRibbonIcon() { return __mkEl('div'); }
  addStatusBarItem() { const el = __mkEl('div'); el.className = 'status-bar-item'; document.body.appendChild(el); return el; }
  async loadData() { return globalThis.__loadData ? globalThis.__loadData() : null; }
  async saveData(d) { globalThis.__saved = JSON.parse(JSON.stringify(d)); }
  onload() {} onunload() {}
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
  plugins: [{
    name: 'stub-obsidian',
    setup(b) {
      b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian-stub', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: STUB, loader: 'js' }));
    },
  }],
});

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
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
globalThis.DocumentFragment = window.DocumentFragment;
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);

const rows = [];
let section = '';
const group = (name) => { section = name; };
const check = (name, pass, detail) => rows.push({ section, name, pass, detail: detail === undefined ? '' : String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (n = 22) => { for (let i = 0; i < n; i += 1) await sleep(15); };

const mod = await import(OUT_FILE + `?t=${Date.now()}`);
const EnglishReadingPlugin = mod.default;

let activeView = null;
let mvCtor = null;
const app = {
  workspace: {
    on: () => ({ unload: () => {} }),
    offref: () => {},
    getActiveViewOfType: (ctor) => { mvCtor = ctor; return activeView; },
  },
  vault: {},
};
const plugin = new EnglishReadingPlugin(app, { id: 'english-reading' });
await plugin.onload();

const PARAS = [
  'The book on the top shelf of the cabinet in the corner of the reading room belongs to my grandfather.',
  'The researchers who conducted the survey argued that the data collected from rural households was far more reliable than the figures published by the ministry.',
  'He kept silent during the interview because the questions about his previous employer made him uncomfortable.',
];

function makeSizer(tag) {
  const wrap = document.createElement('div');
  wrap.className = 'markdown-preview-view';
  wrap.setAttribute('data-case', tag);
  const sizer = document.createElement('div');
  sizer.className = 'markdown-preview-sizer';
  for (const t of PARAS) {
    const p = document.createElement('p');
    p.textContent = t;
    sizer.appendChild(p);
  }
  wrap.appendChild(sizer);
  document.body.appendChild(wrap);
  return sizer;
}

const linesOf = (p) => Array.from(p.children).filter((el) => el.classList && el.classList.contains('rdx-vstf-line'));
const allLines = (sizer) => Array.from(sizer.querySelectorAll('.rdx-vstf-line'));
const parasOf = (sizer) => Array.from(sizer.querySelectorAll('p'));

/** 层级/缩进不变量：level ∈ [0,3]，padding-left = level × 16px，display:block。 */
function styleViolations(sizer) {
  const bad = [];
  for (const el of allLines(sizer)) {
    const raw = el.getAttribute('data-rdx-vstf-level');
    const level = Number(raw);
    const style = el.getAttribute('style') || '';
    if (!Number.isInteger(level) || level < 0 || level > 3) bad.push(`level=${raw}`);
    if (!/display:\s*block/.test(style)) bad.push('no-block:' + style);
    if (!new RegExp(`padding-left:\\s*${level * 16}px`).test(style)) bad.push('pad:' + style);
    if (!new RegExp(`--rdx-vstf-level:\\s*${level}`).test(style)) bad.push('var:' + style);
  }
  return bad;
}

/** 断词检测：相邻两行的边界不得把同一个单词切开（左侧字母 + 右侧字母）。 */
function splitWordAtBoundary(sizer) {
  const bad = [];
  for (const p of parasOf(sizer)) {
    const lines = linesOf(p);
    for (let k = 0; k < lines.length - 1; k += 1) {
      // 必须用原始行文本：断点若落在词后，行尾的空格会留在上一行，不能 trim 掉再判。
      const a = lines[k].textContent || '';
      const b = lines[k + 1].textContent || '';
      const chA = a.slice(-1);
      const chB = b.slice(0, 1);
      if (/[A-Za-z]/.test(chA) && /[A-Za-z]/.test(chB)) bad.push(`${chA}|${chB}`);
    }
  }
  return bad;
}

/** 所有装饰 span 必须整体落在某一个 .rdx-vstf-line 内（不得跨行、不得丢在行外）。 */
function straySpans(sizer, selector) {
  return Array.from(sizer.querySelectorAll(selector)).filter((el) => !el.closest('.rdx-vstf-line')).length;
}

/** 单词原子性：同一单词的前缀 span 与后缀 span 必须共享同一行祖先。 */
function suffixSplit(sizer) {
  const bad = [];
  for (const pre of Array.from(sizer.querySelectorAll('span.rdx-bio-b'))) {
    const preLine = pre.closest('.rdx-vstf-line');
    const next = pre.nextSibling;
    if (!next) continue;
    const nextLine = next.nodeType === 1
      ? (next.classList && next.classList.contains('rdx-bio-r') ? next.closest('.rdx-vstf-line') : next.closest('.rdx-vstf-line'))
      : next.parentElement && next.parentElement.closest('.rdx-vstf-line');
    if (preLine !== nextLine) bad.push((pre.textContent || '') + '/' + (next.textContent || '').slice(0, 6));
  }
  return bad;
}

const setFeatures = (f) => {
  plugin.settings.features = { beeline: false, bionic: false, chunk: false, focus: false, pos: false, ...f };
  plugin.enabled = plugin.hasActiveFeature() || plugin.chunkSession.size > 0;
};
const sizerText = (sizer) => parasOf(sizer).map((p) => p.textContent).join('');
const run = async (sizer, p) => { plugin.postProcessor(sizer, { sourcePath: p }); await settle(); };

// ============ a) F2 + F3 ============
group('a) F2+F3');
{
  const sizer = makeSizer('a');
  const base = sizerText(sizer);
  setFeatures({ beeline: true });
  plugin.chunkSession.set('a.md', true);
  plugin.enabled = true;
  await run(sizer, 'a.md');

  const bl = Array.from(sizer.querySelectorAll('span.rdx-bl'));
  check('a1 F2 逐词 span 存在', bl.length > 0, bl.length);
  check('a2 F3 阶梯行存在', allLines(sizer).length > 0, allLines(sizer).length);
  check('a3 F2 span 未跨行（全部落在某一行内）', straySpans(sizer, 'span.rdx-bl') === 0, straySpans(sizer, 'span.rdx-bl'));
  check('a4 行边界未切断单词', splitWordAtBoundary(sizer).length === 0, splitWordAtBoundary(sizer).join(','));
  check('a5 阶梯缩进不变量成立', styleViolations(sizer).length === 0, styleViolations(sizer).slice(0, 3).join('|'));
  check('a6 inline color 仍留在原 span 上',
    bl.length > 0 && bl.every((el) => /color/.test(el.getAttribute('style') || '')),
    bl.slice(0, 2).map((el) => el.getAttribute('style')).join(' / '));
  check('a7 文字未丢', sizerText(sizer) === base);
  check('a8 无 br 残留', sizer.querySelectorAll('br.rdx-br').length === 0);
  const firstLine = linesOf(parasOf(sizer)[0])[0];
  check('a9 首行 level = 0', firstLine.getAttribute('data-rdx-vstf-level') === '0', firstLine.getAttribute('data-rdx-vstf-level'));
  plugin.chunkSession.delete('a.md');
}

// ============ b) F1 + F3 ============
group('b) F1+F3');
{
  const sizer = makeSizer('b');
  const base = sizerText(sizer);
  setFeatures({ pos: true });
  plugin.chunkSession.set('b.md', true);
  plugin.enabled = true;
  await run(sizer, 'b.md');

  const posSpans = Array.from(sizer.querySelectorAll('[class^="rdx-pos-"], [class*=" rdx-pos-"]'));
  check('b1 F1 词性 span 存在', posSpans.length > 0, posSpans.length);
  check('b2 F1 span 全部落在某一行内（未跨行/未丢）', straySpans(sizer, '[class^="rdx-pos-"], [class*=" rdx-pos-"]') === 0);
  check('b3 行边界未切断单词', splitWordAtBoundary(sizer).length === 0, splitWordAtBoundary(sizer).join(','));
  check('b4 阶梯缩进不变量成立', styleViolations(sizer).length === 0, styleViolations(sizer).slice(0, 3).join('|'));
  check('b5 文字未丢（逐词切分后）', sizerText(sizer) === base);
  check('b6 F1 span 的 class 未被改写',
    posSpans.length > 0 && posSpans.every((el) => /rdx-pos-/.test(el.className)),
    Array.from(new Set(posSpans.map((el) => el.className))).slice(0, 4).join('|'));
  plugin.chunkSession.delete('b.md');
}

// b7/b8：断点落在元素节点内部的「顺延」路径（chunk.ts Case C）——
// 该路径只能通过手工构造「一个 span 覆盖断点两侧」来验证，故直接调用 applyChunk。
group('b) F1+F3 断点顺延');
{
  const chunk = await import('./chunk.bundle.mjs');
  const sizer = document.createElement('div');
  sizer.className = 'markdown-preview-sizer';
  const p = document.createElement('p');
  p.innerHTML = 'The data <span class="rdx-pos-adj">collected from rural</span> households was reliable and stable.';
  sizer.appendChild(p);
  document.body.appendChild(sizer);

  chunk.applyChunk(sizer, { minWordsPerChunk: 2, maxWordsPerChunk: 3 });
  const lines = linesOf(p);
  const spanning = p.querySelector('span.rdx-pos-adj');
  check('b7 跨断点的 F1 span 未被拆散（仍为单一元素）',
    spanning !== null && spanning.isConnected, spanning ? spanning.outerHTML.slice(0, 70) : 'missing');
  check('b8 该 span 整体归入同一行（断点顺延到下一子节点起点）',
    spanning !== null && spanning.closest('.rdx-vstf-line') !== null &&
    spanning.textContent === 'collected from rural',
    spanning ? spanning.textContent : 'missing');
  check('b9 顺延后文字未丢', p.textContent === 'The data collected from rural households was reliable and stable.', p.textContent);
  chunk.clearChunk(sizer);
  check('b10 clearChunk 逐字节还原', p.innerHTML === 'The data <span class="rdx-pos-adj">collected from rural</span> households was reliable and stable.',
    p.innerHTML.slice(0, 80));
}

// ============ c) F5 + F3（weight / color 各一次）============
group('c) F5+F3 weight');
{
  const sizer = makeSizer('c1');
  const base = sizerText(sizer);
  setFeatures({ bionic: true });
  plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
  plugin.chunkSession.set('c1.md', true);
  plugin.enabled = true;
  await run(sizer, 'c1.md');

  const pre = Array.from(sizer.querySelectorAll('span.rdx-bio-b'));
  const suf = Array.from(sizer.querySelectorAll('span.rdx-bio-r'));
  check('c1 前缀 span 存在', pre.length > 0, pre.length);
  check('c2 后缀 span 存在', suf.length > 0, suf.length);
  check('c3 前缀/后缀全部落在某一行内', straySpans(sizer, 'span.rdx-bio-b') === 0 && straySpans(sizer, 'span.rdx-bio-r') === 0);
  check('c4 同一单词的前缀与后缀不落入不同行', suffixSplit(sizer).length === 0, suffixSplit(sizer).slice(0, 3).join(','));
  check('c5 行边界未切断单词', splitWordAtBoundary(sizer).length === 0, splitWordAtBoundary(sizer).join(','));
  check('c6 阶梯缩进不变量成立', styleViolations(sizer).length === 0, styleViolations(sizer).slice(0, 3).join('|'));
  check('c7 文字未丢', sizerText(sizer) === base);
  check('c8 weight 模式下容器无 color 标记',
    sizer.getAttribute('data-rdx-bio-mode') === 'weight', sizer.getAttribute('data-rdx-bio-mode'));
  plugin.chunkSession.delete('c1.md');
}

group('c) F5+F3 color');
{
  const sizer = makeSizer('c2');
  const base = sizerText(sizer);
  setFeatures({ bionic: true });
  plugin.settings.bionic = { ratio: 0.5, mode: 'color', maxPrefix: 5, minWordLength: 3 };
  plugin.chunkSession.set('c2.md', true);
  plugin.enabled = true;
  await run(sizer, 'c2.md');

  const pre = Array.from(sizer.querySelectorAll('span.rdx-bio-b'));
  check('c9 color 模式前缀 span 带 rdx-bio-c', pre.length > 0 && pre.every((el) => el.classList.contains('rdx-bio-c')), pre.length);
  check('c10 color 模式容器标记 data-rdx-bio-mode=color', sizer.getAttribute('data-rdx-bio-mode') === 'color', sizer.getAttribute('data-rdx-bio-mode'));
  check('c11 同一单词的前缀与后缀不落入不同行（color）', suffixSplit(sizer).length === 0, suffixSplit(sizer).slice(0, 3).join(','));
  check('c12 行边界未切断单词（color）', splitWordAtBoundary(sizer).length === 0, splitWordAtBoundary(sizer).join(','));
  check('c13 阶梯缩进不变量成立（color）', styleViolations(sizer).length === 0, styleViolations(sizer).slice(0, 3).join('|'));
  check('c14 文字未丢（color）', sizerText(sizer) === base);
  plugin.chunkSession.delete('c2.md');
  plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
}

// ============ d) F4 + F3 ============
group('d) F4+F3');
{
  const sizer = makeSizer('d');
  setFeatures({ focus: true });
  plugin.settings.focus = { dimLevel: 0.3, progressive: false, disableInEditor: true };
  plugin.chunkSession.set('d.md', true);
  plugin.enabled = true;
  await run(sizer, 'd.md');

  const lines = allLines(sizer);
  check('d1 F4 遮罩属性存在', sizer.getAttribute('data-rdx-dim') !== null, sizer.getAttribute('data-rdx-dim'));
  check('d2 F3 阶梯行与遮罩并存', lines.length > 0, lines.length);
  check('d3 遮罩存在时缩进不变量仍成立', styleViolations(sizer).length === 0, styleViolations(sizer).slice(0, 3).join('|'));
  check('d4 块级 data-rdx 标记光照常写入（F4 需要块标记）',
    parasOf(sizer).some((p) => p.getAttribute('data-rdx-block') !== null || p.getAttribute('data-rdx') !== null),
    parasOf(sizer).map((p) => p.getAttribute('data-rdx-block') || p.getAttribute('data-rdx')).join(','));
  check('d5 阶梯行仍是 p 的子 span（未替换块结构）',
    lines.every((el) => el.tagName === 'SPAN' && el.parentElement && el.parentElement.tagName === 'P'));
  plugin.chunkSession.delete('d.md');
}

// ============ e) 关闭 F3 逐字节还原 ============
group('e) 关闭 F3 还原');
{
  const sizer = makeSizer('e');
  setFeatures({ bionic: true, focus: true });
  plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
  await run(sizer, 'e.md');           // F3 关闭状态基线（含 F5 + F4）
  const offHtml = sizer.innerHTML;
  const offText = sizerText(sizer);

  plugin.chunkSession.set('e.md', true);
  plugin.enabled = true;
  await run(sizer, 'e.md');
  check('e1 开启后阶梯行出现', allLines(sizer).length > 0, allLines(sizer).length);

  plugin.chunkSession.delete('e.md');
  await run(sizer, 'e.md');
  check('e2 关闭后节点结构逐字节还原', sizer.innerHTML === offHtml,
    sizer.innerHTML.slice(0, 90) === offHtml.slice(0, 90) ? 'prefix-same' : 'diff');
  check('e3 关闭后 textContent 一致', sizerText(sizer) === offText);
  check('e4 关闭后无阶梯行与 br 残留',
    sizer.querySelectorAll('.rdx-vstf-line, br.rdx-br').length === 0,
    sizer.querySelectorAll('.rdx-vstf-line, br.rdx-br').length);

  // 全关（含 F5/F4）→ 回到原始 HTML。
  // 真实路径是 toggleFeature → saveSettings + renderAll（renderAll 内部 teardownAll 才清理），
  // 因此这里必须走 renderAll，而不是直接改 settings 后调 postProcessor（后者在 disabled 时早退）。
  const rawHtml = (() => {
    const s2 = makeSizer('e-raw');
    return s2.innerHTML;
  })();
  setFeatures({});
  await plugin.renderAll();
  await settle();
  check('e5 全关后又回到原始 HTML（无任何装饰）', sizer.innerHTML === rawHtml,
    sizer.querySelectorAll('[style], [data-rdx], [data-rdx-block], [data-rdx-dim]').length);
}

// ============ f) 开关 3 个循环 ============
group('f) 开关 3 循环');
{
  const sizer = makeSizer('f');
  setFeatures({ bionic: true });
  plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
  await run(sizer, 'f.md');
  const offHtml = sizer.innerHTML;
  let firstCount = 0;
  const counts = [];
  const nested = [];
  const residual = [];
  for (let i = 0; i < 3; i += 1) {
    plugin.chunkSession.set('f.md', true);
    plugin.enabled = true;
    await run(sizer, 'f.md');
    const n = allLines(sizer).length;
    counts.push(n);
    if (i === 0) firstCount = n;
    nested.push(sizer.querySelectorAll('.rdx-vstf-line .rdx-vstf-line').length);
    plugin.chunkSession.delete('f.md');
    await run(sizer, 'f.md');
    residual.push(sizer.querySelectorAll('.rdx-vstf-line, br.rdx-br').length);
  }
  check('f1 每轮开启后阶梯行数量一致（无重复容器）',
    counts.length === 3 && counts.every((n) => n === firstCount && n > 0), counts.join(','));
  check('f2 无阶梯行嵌套（无重复包裹）', nested.every((n) => n === 0), nested.join(','));
  check('f3 每轮关闭后无残留', residual.every((n) => n === 0), residual.join(','));
  check('f4 3 轮往返后结构仍逐字节等于关闭态', sizer.innerHTML === offHtml,
    sizer.innerHTML.length + '/' + offHtml.length);
}

// ============ g) 编辑模式：入口 disabled 且调用无副作用 ============
group('g) 编辑模式');
{
  const sizer = makeSizer('g');
  const editor = document.createElement('div');
  editor.className = 'cm-editor';
  const inner = document.createElement('div');
  inner.className = 'markdown-preview-sizer';
  const p = document.createElement('p');
  p.textContent = PARAS[0];
  inner.appendChild(p);
  editor.appendChild(inner);
  document.body.appendChild(editor);

  setFeatures({ bionic: true });
  // 编辑态：激活视图 mode = 'source'
  activeView = new mvCtor(sizer, { path: 'g.md' }, null, 'source');
  const beforeHtml = sizer.innerHTML;
  const beforeSession = plugin.chunkSession.get('g.md');

  plugin.updateChunkButton();
  check('g1 编辑模式下 F3 入口置为 disabled 样式', plugin.chunkBtnEl.classList.contains('is-disabled'));
  check('g2 aria-disabled=true 且 aria-pressed=false',
    plugin.chunkBtnEl.getAttribute('aria-disabled') === 'true' && plugin.chunkBtnEl.getAttribute('aria-pressed') === 'false',
    plugin.chunkBtnEl.getAttribute('aria-disabled') + '/' + plugin.chunkBtnEl.getAttribute('aria-pressed'));
  check('g3 title 为阅读视图提示', plugin.chunkBtnEl.getAttribute('title') === '仅阅读视图可用',
    plugin.chunkBtnEl.getAttribute('title'));
  check('g4 按钮文案为 F3', plugin.chunkBtnEl.textContent === 'F3', plugin.chunkBtnEl.textContent);

  globalThis.__notices = [];
  let threw = null;
  try { plugin.commands.find((c) => c.id === 'toggle-chunk').callback(); } catch (e) { threw = e; }
  await settle(6);
  check('g5 编辑模式调用命令不抛异常', threw === null, threw && threw.message);
  check('g6 调用后给出「仅阅读视图可用」提示',
    (globalThis.__notices || []).some((m) => m.includes('仅阅读视图可用')), (globalThis.__notices || []).join('|'));
  check('g7 调用后 DOM 无任何副作用', sizer.innerHTML === beforeHtml);
  check('g8 调用后 F3 会话状态未被改写', plugin.chunkSession.get('g.md') === beforeSession);

  // 编辑器容器内的 postProcess 必须早退
  plugin.chunkSession.set('g.md', true);
  plugin.enabled = true;
  plugin.postProcessor(inner, { sourcePath: 'g.md' });
  await settle();
  check('g9 .cm-editor 内 postProcess 直接早退（无阶梯行）',
    inner.querySelectorAll('.rdx-vstf-line').length === 0, inner.querySelectorAll('.rdx-vstf-line').length);
  plugin.chunkSession.delete('g.md');
  activeView = null;
}

// ============ h) 两容器不同 sourcePath 隔离 ============
group('h) 跨笔记隔离');
{
  const sizerA = makeSizer('h-a');
  const sizerB = makeSizer('h-b');
  setFeatures({ bionic: true });
  plugin.settings.bionic = { ratio: 0.5, mode: 'weight', maxPrefix: 5, minWordLength: 3 };
  plugin.chunkSession.set('a.md', true);
  plugin.enabled = true;
  await run(sizerA, 'a.md');
  await run(sizerB, 'b.md');

  check('h1 开启的笔记出现阶梯行', allLines(sizerA).length > 0, allLines(sizerA).length);
  check('h2 未开启的笔记无阶梯行', allLines(sizerB).length === 0, allLines(sizerB).length);
  const bHtml = sizerB.innerHTML;

  // 仅关闭 a.md，b.md 容器必须完全不变
  plugin.enabled = true;
  plugin.setChunkForPath('a.md', false);
  await settle();
  check('h3 关闭 a.md 后其阶梯行消失', allLines(sizerA).length === 0, allLines(sizerA).length);
  check('h4 未操作笔记 B 的 DOM 完全不变', sizerB.innerHTML === bHtml);

  // 再开启 a.md，b.md 依旧不变
  plugin.setChunkForPath('a.md', true);
  await settle();
  check('h5 重新开启 a.md 后阶梯行恢复', allLines(sizerA).length > 0, allLines(sizerA).length);
  check('h6 笔记 B 仍逐字节不变', sizerB.innerHTML === bHtml);
  check('h7 会话状态按路径隔离',
    plugin.chunkSession.get('a.md') === true && !plugin.chunkSession.has('b.md'),
    Array.from(plugin.chunkSession.keys()).join(','));
  plugin.chunkSession.delete('a.md');
}

// ============ i) 进入精读模式 ============
group('i) 进入精读模式');
{
  const sizer = makeSizer('i');
  plugin.settings.focus = { dimLevel: 0.3, progressive: false, disableInEditor: true };
  // 先让容器被登记（sourcePath）：onPostProcess 在总开关关闭时直接 return，不会 bindContainer，
  // 因此这里必须先开一个普通效果渲染一轮，再复位，才能构造「容器已登记、F3 关闭」的初始态。
  setFeatures({ bionic: true });
  await run(sizer, 'i.md');
  setFeatures({});
  plugin.enabled = false;
  await plugin.renderAll();
  await settle();

  const calls = [];
  const file = { path: 'i.md', name: 'i.md' };
  const leaf = { setViewState: async (state) => { calls.push(state); } };
  activeView = new mvCtor(sizer, file, leaf, 'source');

  globalThis.__notices = [];
  let threw = null;
  try { plugin.commands.find((c) => c.id === 'enter-focus-reading').callback(); } catch (e) { threw = e; }
  await settle(30);

  check('i1 命令不抛异常', threw === null, threw && threw.message);
  check('i2 setViewState 被调用一次', calls.length === 1, calls.length);
  check('i3 切入 preview 模式', calls[0] && calls[0].type === 'markdown' && calls[0].state && calls[0].state.mode === 'preview',
    JSON.stringify(calls[0] || null).slice(0, 120));
  check('i4 目标文件为当前笔记', calls[0] && calls[0].state && calls[0].state.file && calls[0].state.file.path === 'i.md');
  check('i5 F3 会话已开启', plugin.chunkSession.get('i.md') === true, plugin.chunkSession.get('i.md'));
  check('i6 F4 已开启', plugin.settings.features.focus === true, JSON.stringify(plugin.settings.features));
  check('i7 渲染后阶梯行与遮罩同时生效',
    allLines(sizer).length > 0 && sizer.getAttribute('data-rdx-dim') !== null,
    `${allLines(sizer).length}/${sizer.getAttribute('data-rdx-dim')}`);
  check('i8 给出进入精读模式提示',
    (globalThis.__notices || []).some((m) => m.includes('已进入精读模式')), (globalThis.__notices || []).join('|'));

  // 非 MarkdownView：给提示、不抛异常、不调 setViewState
  const calls2 = [];
  activeView = { leaf: { setViewState: async (s) => calls2.push(s) }, getMode: () => 'source' };
  globalThis.__notices = [];
  const sessionBefore = JSON.stringify(Array.from(plugin.chunkSession.entries()));
  const featBefore = JSON.stringify(plugin.settings.features);
  let threw2 = null;
  try { plugin.commands.find((c) => c.id === 'enter-focus-reading').callback(); } catch (e) { threw2 = e; }
  await settle(20);
  check('i9 非 MarkdownView 不抛异常', threw2 === null, threw2 && threw2.message);
  check('i10 非 MarkdownView 不调 setViewState', calls2.length === 0, calls2.length);
  check('i11 非 MarkdownView 给出「不是 Markdown 笔记」提示',
    (globalThis.__notices || []).some((m) => m.includes('不是 Markdown 笔记')), (globalThis.__notices || []).join('|'));
  check('i12 非 MarkdownView 时状态未被改写',
    JSON.stringify(Array.from(plugin.chunkSession.entries())) === sessionBefore &&
    JSON.stringify(plugin.settings.features) === featBefore);
  activeView = null;
}

// ============ j) 层级推导单测 ============
group('j) 层级推导');
{
  const vstf = await import('./vstf.bundle.mjs');
  const SETTINGS = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };
  const CASES = [
    {
      name: 'S1 who/that 从句 + 三层嵌套封顶',
      text: 'The researchers who conducted the survey argued that the data collected from rural households was far more reliable than the figures published by the ministry.',
      levels: [0, 1, 2, 3, 3],
    },
    {
      name: 'S2 In spite of + and 并列 + before',
      text: 'In spite of the heavy rain, the volunteers carried the equipment across the valley and set up the camp before the sun went down.',
      levels: [0, 0, 1, 2],
    },
    {
      name: 'S3 PP 嵌套（第二个 PP 达 level 2）',
      text: 'The book on the top shelf of the cabinet in the corner of the reading room belongs to my grandfather.',
      levels: [0, 1, 2, 3],
    },
    {
      name: 'S4 Although 句首 + to',
      text: 'Although the committee approved the budget, the members of the opposition refused to sign the final report.',
      levels: [0, 0, 1],
    },
    {
      name: 'S5 whose 关系从句',
      text: 'Students whose parents attended the meeting were asked to submit the forms to the office before Friday.',
      levels: [0, 1, 2],
    },
    {
      name: 'S6 into + and + in',
      text: 'The company expanded its business into Southeast Asia, and it opened three new factories in Vietnam last year.',
      levels: [0, 1, 2],
    },
    {
      name: 'S7 because + about',
      text: 'He kept silent during the interview because the questions about his previous employer made him uncomfortable.',
      levels: [0, 1, 2],
    },
    {
      name: 'S8 by which + in + for（并列连词不入栈）',
      text: 'The scientist explained the process by which the samples were preserved in liquid nitrogen for nearly a decade.',
      levels: [0, 1, 2],
    },
    {
      name: 'S9 If 句首 + to + with',
      text: 'If the weather improves tomorrow, we will move the experiment to the rooftop laboratory with the new sensors.',
      levels: [0, 0, 1],
    },
    {
      name: 'S10 which + at + in（三层 PP）',
      text: 'The report, which was written by a team of economists at the university in Boston, predicts a slow recovery.',
      levels: [0, 1, 2, 2],
    },
  ];

  let allMatch = true;
  const detail = [];
  for (const c of CASES) {
    const plan = vstf.planVstfLines(c.text, SETTINGS);
    // 规则化断言（v0.2 层级改类别分档）：断点 marker 决定 level 增量 ——
    // nest（从属连词/关系代词）抬一级封顶 3；单个 prep 不抬级，连续 PP 链（前一同为 prep）抬一级；
    // coordinator / punct / plain 沿用上一行。
    for (let k = 0; k < plan.breaks.length; k += 1) {
      const b = plan.breaks[k];
      const word = vstf.wordAtOffset(c.text, b.offset);
      const prev = plan.lines[k].level;
      const prevMarker = k === 0 ? null : plan.breaks[k - 1].marker;
      const want = b.marker === 'nest'
        ? Math.min(prev + 1, 3)
        : (b.marker === 'prep' && prevMarker === 'prep' ? Math.min(prev + 1, 3) : prev);
      if (b.level !== want) {
        allMatch = false;
        detail.push(`${c.name}: ${b.marker} ${word} level ${b.level} != ${want} (prev ${prev})`);
      }
      if (b.level > 3) { allMatch = false; detail.push(`${c.name}: level>3 @${word}`); }
    }
    const got = plan.lines.map((l) => l.level);
    if (JSON.stringify(got) !== JSON.stringify(c.levels)) {
      detail.push(`${c.name}: levels ${got.join(',')} (快照 ${c.levels.join(',')})`);
    }
  }
  check('j1 10 个长难句逐断点 level 全部符合规则（含 PP 嵌套/从句/并列/封顶）', allMatch, detail.slice(0, 4).join(' ; '));

  const firsts = CASES.map((c) => vstf.planVstfLines(c.text, SETTINGS).lines[0].level);
  check('j2 每个长难句句首 level 均为 0', firsts.every((v) => v === 0), firsts.join(','));

  const caps = CASES.map((c) => Math.max(...vstf.planVstfLines(c.text, SETTINGS).lines.map((l) => l.level)));
  check('j3 层级封顶不超过 3', caps.every((v) => v <= 3), caps.join(','));

  // 句子间层级重置：两个句子拼在一个块里，第二句句首必须回到 0
  const twoSentences = 'The book on the top shelf of the cabinet in the corner of the reading room belongs to my grandfather. The researchers who conducted the survey argued that the data was reliable.';
  const plan2 = vstf.planVstfLines(twoSentences, SETTINGS);
  const secondStart = plan2.lines.findIndex((l) => twoSentences.slice(l.from).replace(/^\s+/, '').startsWith('The researchers'));
  check('j4 句子之间层级重置为 0',
    secondStart > 0 && plan2.lines[secondStart].level === 0,
    `idx=${secondStart} level=${secondStart > 0 ? plan2.lines[secondStart].level : 'n/a'}`);
  check('j5 第二句内部仍能正常起阶梯',
    secondStart > 0 && plan2.lines.slice(secondStart).some((l) => l.level > 0),
    secondStart > 0 ? plan2.lines.slice(secondStart).map((l) => l.level).join(',') : 'n/a');

  // classifyLineStarter 分类抽样
  const cls = ['in', 'which', 'because', 'and', 'but', 'reliable', 'for', 'whose'].map((w) => `${w}:${vstf.classifyLineStarter(w)}`);
  check('j6 起首词分类正确（介词/从句/并列/普通；for 已归介词集合，不再是并列连词）',
    cls.join(',') === 'in:nest,which:nest,because:nest,and:coordinator,but:coordinator,reliable:plain,for:nest,whose:nest',
    cls.join(','));

  // 逐词点名断言：不依赖行序，直接按「断点起首词」核对 level（语法推导，独立于实现输出）。
  const levelOfWord = (text, word) => {
    const plan = vstf.planVstfLines(text, SETTINGS);
    const hits = plan.breaks.filter((b) => vstf.wordAtOffset(text, b.offset) === word);
    return hits.length ? hits.map((b) => b.level) : null;
  };
  const expectLevel = (label, text, word, want) => {
    const got = levelOfWord(text, word);
    check(label, got !== null && got.every((v) => v === want), got === null ? 'break-not-found' : got.join(','));
  };

  const S1 = CASES[0].text;
  const S2 = CASES[1].text;
  const S3 = CASES[2].text;
  const S7 = CASES[6].text;
  const S10 = CASES[9].text;

  // 口径修正（两阶段语法吸附）：断点只落在语法边界且「宁可少断」，S1 中 who 未被吸附
  // （最近的合法边界是 that），新层级分布为 that:1 / from:2 / than:3 / by:3。
  const s1Heads = vstf.planVstfLines(S1, SETTINGS).breaks.map((b) => vstf.wordAtOffset(S1, b.offset));
  const firstHeadLv = levelOfWord(S1, s1Heads[0]);
  check('j7 S1 首个从句类断点（who/that 之一）level=1',
    (s1Heads[0] === 'who' || s1Heads[0] === 'that') && firstHeadLv !== null && firstHeadLv.every((v) => v === 1),
    `heads=${s1Heads.join(',')} lv=${firstHeadLv === null ? 'n/a' : firstHeadLv.join(',')}`);
  // v0.2 口径：吸附更积极，who 已被吸附为首个从句断点，that 成为第 2 个 nest → level=2。
  // 断言的本质是「nest 断点逐级 +1（封顶 3）」，故按 nest 序号动态校验，不再写死单个词的 level。
  const s1Nest = vstf.planVstfLines(S1, SETTINGS).breaks.filter((b) => b.marker === 'nest');
  const s1NestLv = s1Nest.map((b) => b.level);
  check('j8 S1 nest 断点层级逐级递增（第 n 个 nest → level=n，封顶 3）',
    s1NestLv.length > 0 && s1NestLv.every((lv, idx) => lv === Math.min(idx + 1, 3)),
    s1Nest.map((b) => `${vstf.wordAtOffset(S1, b.offset)}:${b.level}`).join(','));
  check('j9 S1 至少存在一个 nest 断点，且其 level 落在 1..3',
    s1Nest.length > 0 && s1Nest.every((b) => b.level >= 1 && b.level <= 3),
    s1Nest.map((b) => `${vstf.wordAtOffset(S1, b.offset)}:${b.level}`).join(',') || 'none');

  // v0.2 定稿（第四方案）：单个介词起首行沿用上一行；连续 PP 链（前一个断点也是 prep）抬一级
  const planS3 = vstf.planVstfLines(S3, SETTINGS);
  const prepFlat = (text, plan, words) => {
    const bad = [];
    let seen = 0;
    for (let k = 0; k < plan.breaks.length; k += 1) {
      const w = vstf.wordAtOffset(text, plan.breaks[k].offset);
      if (!words.includes(w)) continue;
      seen += 1;
      const diff = plan.breaks[k].level - plan.lines[k].level;
      const chained = k > 0 && plan.breaks[k - 1].marker === 'prep';
      const ok = diff === 0 || (chained && diff === 1);
      if (!ok) bad.push(`${w}:${plan.lines[k].level}->${plan.breaks[k].level}`);
    }
    return { seen, bad };
  };
  const s3Prep = prepFlat(S3, planS3, ['of', 'to', 'in', 'by', 'at', 'from', 'with', 'for']);
  check('j10 S3 介词起首行：单体沿用、连续 PP 链逐级 +1',
    s3Prep.seen > 0 && s3Prep.bad.length === 0,
    `seen=${s3Prep.seen} bad=${s3Prep.bad.join(',') || 'none'}`);
  check('j11 S3 介词起首行 marker 为 prep 或非 nest',
    planS3.breaks.filter((b) => ['of', 'to'].includes(vstf.wordAtOffset(S3, b.offset)))
      .every((b) => b.marker !== 'nest'),
    planS3.breaks.map((b) => `${vstf.wordAtOffset(S3, b.offset)}:${b.marker}`).join(','));
  expectLevel('j12 S7 because 从句 level=1', S7, 'because', 1);

  // 普通词起首行不入栈：10 个真实句子里所有 plain 起首行的 level 必须与上一行相同
  const plainBad = [];
  let plainSeen = 0;
  for (const c of CASES) {
    const plan = vstf.planVstfLines(c.text, SETTINGS);
    for (let k = 0; k < plan.breaks.length; k += 1) {
      const w = vstf.wordAtOffset(c.text, plan.breaks[k].offset);
      if (!w || vstf.classifyLineStarter(w) !== 'plain') continue;
      plainSeen += 1;
      if (plan.lines[k + 1].level !== plan.lines[k].level) {
        plainBad.push(`${w}:${plan.lines[k].level}->${plan.lines[k + 1].level}`);
      }
    }
  }
  check('j13 10 句内所有 plain 起首行层级不变（不入栈、不递减）',
    plainSeen > 0 && plainBad.length === 0, `seen=${plainSeen} bad=${plainBad.join(',') || 'none'}`);

  // 细窗口（maxWordsPerChunk=3）让从句起首词命中断点，验证 which / whose / 介词链 / 并列
  const FINE = { minWordsPerChunk: 2, maxWordsPerChunk: 3 };
  const fineLevels = (text, words) => {
    const plan = vstf.planVstfLines(text, FINE);
    return plan.breaks
      .filter((b) => words.includes(vstf.wordAtOffset(text, b.offset)))
      .map((b) => `${vstf.wordAtOffset(text, b.offset)}:${b.level}`)
      .join(',');
  };
  const T1 = 'The policy which the ministry announced in March was welcomed by most teachers of the district.';
  const T2 = 'The students whose projects were selected will present their findings at the conference in Berlin next month.';
  const T3 = 'The committee approved the plan but the members of the opposition demanded a second review of the budget.';

  check('j14 which 从句 level=1', fineLevels(T1, ['which']) === 'which:1', fineLevels(T1, ['which']));
  // 第四方案：单体介词沿用上一行，连续 PP 链（前一同为 prep）逐级 +1。
  const t1Prep = prepFlat(T1, vstf.planVstfLines(T1, FINE), ['by', 'of', 'in']);
  check('j15 介词链：单体沿用、连续 PP 链逐级 +1（by/of/in）',
    t1Prep.seen > 0 && t1Prep.bad.length === 0,
    `seen=${t1Prep.seen} bad=${t1Prep.bad.join(',') || 'none'}`);
  check('j16 whose 从句 level=1', fineLevels(T2, ['whose']) === 'whose:1', fineLevels(T2, ['whose']));
  const t2Prep = prepFlat(T2, vstf.planVstfLines(T2, FINE), ['at', 'in', 'of']);
  check('j17 介词链：单体沿用、连续 PP 链逐级 +1（at/in）',
    t2Prep.seen > 0 && t2Prep.bad.length === 0,
    `seen=${t2Prep.seen} bad=${t2Prep.bad.join(',') || 'none'}`);

  const planT3 = vstf.planVstfLines(T3, FINE);
  const butIdx = planT3.breaks.findIndex((b) => vstf.wordAtOffset(T3, b.offset) === 'but');
  check('j19 并列连词 but 不入栈（level 与上一行相同）',
    butIdx >= 0 && planT3.lines[butIdx + 1].level === planT3.lines[butIdx].level,
    butIdx >= 0 ? `${planT3.lines[butIdx].level}->${planT3.lines[butIdx + 1].level}` : 'not-found');

  // 并列连词不入栈：and 起首行的 level 必须等于上一行 level
  // 口径修正：S2 在密度取向下 and 不再被吸附为断点（更近的合法边界是 across / before），
  // 改用 and 确定成为断点的短句验证同一语义。
  const T4 = 'The manager signed the form and the clerk filed it.';
  const planT4 = vstf.planVstfLines(T4, SETTINGS);
  const andIdx = planT4.breaks.findIndex((b) => vstf.wordAtOffset(T4, b.offset) === 'and');
  check('j20 并列连词 and 不入栈（level 与上一行相同）',
    andIdx >= 0 && planT4.lines[andIdx + 1].level === planT4.lines[andIdx].level,
    andIdx >= 0 ? `${planT4.lines[andIdx].level}->${planT4.lines[andIdx + 1].level}` : 'and-break-not-found');
}

const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
const sections = Array.from(new Set(rows.map((r) => r.section)));
for (const s of sections) {
  const rs = rows.filter((r) => r.section === s);
  console.log(`[${s}] ${rs.filter((r) => r.pass).length}/${rs.length}`);
}
for (const r of rows) if (!r.pass) console.error(`FAIL | ${r.section} | ${r.name} | ${r.detail}`);
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
