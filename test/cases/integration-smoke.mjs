// 集成层冒烟测试（非交付产物，写入 dev_root/temp）
// 用 esbuild 把 src/main.ts 打成 ESM，obsidian 用最小 stub 替换，在 jsdom 中验证：
// 属性镜像、F5/F4 落地、排除区跳过、总开关与卸载后的 DOM 完全还原、设置页交互链路。
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import process from 'node:process';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const OUT_FILE = path.join(DEV_ROOT, 'temp', 'integration.bundle.mjs');

const OBSIDIAN_STUB = `
function __mkEl(tag) {
  const el = document.createElement(tag);
  el.toggleClass = (cls, on) => {
    const want = on === undefined ? !el.classList.contains(cls) : Boolean(on);
    if (want) el.classList.add(cls); else el.classList.remove(cls);
    return el;
  };
  el.addClass = (c) => { el.classList.add(c); return el; };
  el.removeClass = (c) => { el.classList.remove(c); return el; };
  el.setText = (t) => { el.textContent = t; return el; };
  el.empty = () => { el.textContent = ''; return el; };
  el.createEl = (t, o) => {
    const child = __mkEl(t);
    if (o && o.text) child.textContent = o.text;
    if (o && o.cls) child.className = o.cls;
    el.appendChild(child);
    return child;
  };
  el.createDiv = (o) => el.createEl('div', o);
  el.createSpan = (o) => el.createEl('span', o);
  return el;
}
export class Notice { constructor(msg) { this.message = msg; globalThis.__notices.push(msg); } }
export class Dropdown {
  constructor() { this.value = undefined; this.options = []; }
  addOption(v, d) { this.options.push([v, d]); return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  onChange(cb) { this.cb = cb; return this; }
  fire(v) { this.value = v; if (this.cb) this.cb(v); }
}
export class Toggle {
  constructor() { this.value = false; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  setDisabled(v) { this.disabled = v; return this; }
  onChange(cb) { this.cb = cb; return this; }
  fire(v) { this.value = v; if (this.cb) this.cb(v); }
}
export class Slider {
  constructor() { this.value = 0; }
  setLimits(a, b, c) { this.limits = [a, b, c]; return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  getValuePretty() { return String(this.value); }
  setDynamicTooltip() { return this; }
  onChange(cb) { this.cb = cb; return this; }
  fire(v) { this.value = v; if (this.cb) this.cb(v); }
}
export class Button {
  setButtonText(t) { this.text = t; return this; }
  setCta() { return this; }
  onClick(cb) { this.cb = cb; return this; }
  fire() { if (this.cb) this.cb(); }
}
export class Setting {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.components = [];
    (globalThis.__settingRows = globalThis.__settingRows || []).push(this);
  }
  setName(n) {
    this.name = n;
    if (this.containerEl && typeof this.containerEl.appendChild === 'function') {
      const el = __mkEl('div');
      el.className = 'setting-item-name';
      el.textContent = n;
      this.containerEl.appendChild(el);
    }
    return this;
  }
  setDesc(d) { this.desc = d; return this; }
  setHeading() { this.heading = true; return this; }
  setDisabled(v) { this.disabled = v; return this; }
  then(cb) { cb(this); return this; }
  addDropdown(cb) { const c = new Dropdown(); this.components.push(c); cb(c); return this; }
  addToggle(cb) { const c = new Toggle(); this.components.push(c); cb(c); return this; }
  addSlider(cb) { const c = new Slider(); this.components.push(c); cb(c); return this; }
  addButton(cb) { const c = new Button(); this.components.push(c); cb(c); return this; }
}
export class View {}
export class ItemView extends View {
  constructor(leaf) { this.leaf = leaf; this.containerEl = document.createElement('div'); }
  getViewType() { return 'markdown'; }
}
export class MarkdownView extends ItemView {
  constructor(leaf) { super(leaf); this.file = null; this.editor = { getValue: () => '' }; }
  getMode() { return 'source'; }
}
export class TFile { constructor(fp) { this.path = fp; this.basename = fp.split('/').pop(); } }
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = __mkEl('div'); }
}
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.stored = null; this.commands = []; }
  addSettingTab(tab) { this.settingTab = tab; }
  registerMarkdownPostProcessor(fn) { this.postProcessor = fn; return fn; }
  registerEditorExtension() { throw new Error('P1 禁止注册编辑器扩展（CM6）'); }
  addCommand(cmd) { this.commands.push(cmd); return cmd; }
  addStatusBarItem() { const el = __mkEl('div'); el.className = 'status-bar-item'; document.body.appendChild(el); return el; }
  addRibbonIcon() { return __mkEl('div'); }
  registerDomEvent(el, ev, cb) { el.addEventListener(ev, cb); }
  registerEvent() {}
  async loadData() { return this.stored; }
  async saveData(d) { this.stored = JSON.parse(JSON.stringify(d)); }
  onload() {}
  onunload() {}
}
`;

globalThis.__notices = [];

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
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: OBSIDIAN_STUB, loader: 'js' }));
      },
    },
  ],
});
process.env.__BUNDLE_OK__ = '1';
const SETTINGS_OUT = path.join(DEV_ROOT, 'temp', 'integration-settings.bundle.mjs');
await build({
  entryPoints: [path.join(DEV_ROOT, 'src', 'settings.ts')],
  outfile: SETTINGS_OUT,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  logLevel: 'silent',
  external: ['electron'],
  plugins: [
    {
      name: 'stub-obsidian-settings',
      setup(b) {
        b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian-stub', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: OBSIDIAN_STUB, loader: 'js' }));
      },
    },
  ],
});

const bundleSrc = await import('node:fs').then((fs) => fs.readFileSync(OUT_FILE, 'utf8'));
const forbidden = ['@codemirror', '@lezer', 'EditorView', 'StateField'];
const hits = forbidden.filter((k) => bundleSrc.includes(k));

// ---------------------------------------------------------------- DOM 准备
const BASELINE_HTML = [
  '<div class="markdown-preview-view"><div class="markdown-preview-sizer">',
  '<p>Bionic reading splits words so the eye finds an anchor quickly.</p>',
  '<pre><code>const answer = 42; // code must stay untouched</code></pre>',
  '<blockquote><p>Second block carries enough words for the focus mask.</p></blockquote>',
  '<div class="table-wrapper"><table><tbody><tr><td>cell text here</td></tr></tbody></table></div>',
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
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);

const sizer = window.document.querySelector('.markdown-preview-sizer');
const baselineInner = sizer.innerHTML;

const results = [];
function check(name, passed, detail) {
  results.push({ name, passed, detail });
  if (!passed) console.error(`FAIL: ${name}${detail ? ' -> ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (n = 6) => {
  for (let i = 0; i < n; i += 1) await sleep(12);
};

const mod = await import(OUT_FILE + `?t=${Date.now()}`);
const { default: EnglishReadingPlugin } = mod;
const settingsMod = await import(SETTINGS_OUT + `?s=${Date.now()}`);
const { RdSettingsTab } = settingsMod;

check('bundle 未引入 CM6/Lezer', hits.length === 0, hits.join(','));
check('默认导出为插件类', typeof EnglishReadingPlugin === 'function');

const app = { workspace: { on: () => ({}) }, vault: {} };
const plugin = new EnglishReadingPlugin(app, { id: 'english-reading' });

await plugin.onload();
await settle();

check('onload 后 body 带 data-rdx="on"', window.document.body.getAttribute('data-rdx') === 'on');
check('F5 模式镜像到 document 级容器', window.document.body.getAttribute('data-rdx-bio-mode') === 'weight');
check('默认预设为 scan', plugin.settings.preset === 'scan');
check('scan 只开 F5+F4', plugin.settings.features.bionic === true && plugin.settings.features.focus === true && plugin.settings.features.beeline === false && plugin.settings.features.pos === false && plugin.settings.features.chunk === false);
check('注册了 9 个命令', plugin.commands.length === 9, String(plugin.commands.length));
check('命令 id 齐全', ['toggle-all', 'cycle-preset', 'toggle-bionic', 'toggle-focus', 'toggle-chunk', 'toggle-beeline', 'toggle-pos'].every((id) => plugin.commands.some((c) => c.id === id)), plugin.commands.map((c) => c.id).join(','));
check('状态栏显示预设与激活态', typeof plugin.statusEl?.textContent === 'string' && plugin.statusEl.textContent.includes('scan'), plugin.statusEl?.textContent);

// ---------------------------------------------------------------- 单块后处理
const blocks = Array.from(sizer.children);
for (const block of blocks) await plugin.postProcessor(block);
await settle();

const p1 = sizer.querySelector('p');
const pre = sizer.querySelector('pre');
const bioSpans = p1.querySelectorAll('.rdx-bio').length;
check('F5 在正文段落产生前缀 span', bioSpans > 0, String(bioSpans));
check('F5 前缀 span 同时带 rdx-bio-b', p1.querySelectorAll('span.rdx-bio.rdx-bio-b').length === bioSpans);
check('C7：pre/code 内零 F5 覆盖', pre.querySelectorAll('.rdx-bio').length === 0);
check('C7：table 内零 F5 覆盖', sizer.querySelector('.table-wrapper').querySelectorAll('.rdx-bio').length === 0);
check('段落文本内容未被破坏', p1.textContent === 'Bionic reading splits words so the eye finds an anchor quickly.', p1.textContent);

// F4 只给「可读文本块」打标记，pre（代码）与 table-wrapper 属于排除区，按 C7 不应被覆盖
const textBlocks = blocks.filter((b) => !b.matches('pre, .table-wrapper'));
const exclBlocks = blocks.filter((b) => b.matches('pre, .table-wrapper'));
check('F4 给文本块打上 data-rdx-block', textBlocks.length > 0 && textBlocks.every((b) => b.hasAttribute('data-rdx-block')), textBlocks.map((b) => `${b.tagName}:${b.getAttribute('data-rdx-block')}`).join(','));
check('F4 不给代码/表格排除区打标记（C7）', exclBlocks.every((b) => !b.hasAttribute('data-rdx-block')), exclBlocks.map((b) => `${b.tagName}:${b.getAttribute('data-rdx-block')}`).join(','));
const focusCount = blocks.filter((b) => b.getAttribute('data-rdx-block') === 'focus').length;
check('F4 恰好一个焦点块', focusCount === 1, String(focusCount));
check('F4 容器写 data-rdx-dim', sizer.hasAttribute('data-rdx-dim'));
check('F4 淡化开关镜像到 document 级容器', window.document.body.getAttribute('data-rdx-dim') === 'on');

// ---------------------------------------------------------------- 总开关（关闭 → 完整还原）
const toggleAll = plugin.commands.find((c) => c.id === 'toggle-all');
await toggleAll.callback();
await settle();

check('toggle-all 关闭后 body 无 data-rdx', window.document.body.getAttribute('data-rdx') === null);
check('toggle-all 关闭后无残留 rdx-* 属性', window.document.querySelectorAll('[data-rdx], [data-rdx-block], [data-rdx-dim], [data-rdx-focus], [data-rdx-peek], [data-rdx-bio-mode]').length === 0);
check('toggle-all 关闭后 DOM 逐字节还原', sizer.innerHTML === baselineInner, sizer.innerHTML.slice(0, 120));
check('状态栏标注已关闭', plugin.statusEl.textContent.includes('已关闭'), plugin.statusEl.textContent);

await toggleAll.callback();
await settle();
check('toggle-all 再次开启后恢复 F5', sizer.querySelectorAll('.rdx-bio').length > 0);
check('toggle-all 再次开启后恢复 F4', sizer.hasAttribute('data-rdx-dim'));

// ---------------------------------------------------------------- 设置页链路
globalThis.__settingRows = [];
const tab = new RdSettingsTab(app, plugin);
tab.display();
check('设置页渲染未抛错且容器有内容', tab.containerEl.childElementCount > 0, String(tab.containerEl.childElementCount));
const heading = tab.containerEl.querySelector('h2')?.textContent ?? tab.containerEl.textContent.slice(0, 20);
check('设置页标题为「英语阅读增强」', (tab.containerEl.textContent || '').includes('英语阅读增强'), heading);

// 找到预设下拉与 F5 比例滑块
const plain = JSON.parse(JSON.stringify({ n: 1 })); // 仅用于避免未使用变量告警
void plain;
const settingsInstances = [];
const walk = (el) => {
  if (el.__settings) settingsInstances.push(el.__settings);
  Array.from(el.children || []).forEach(walk);
};
walk(tab.containerEl);

// 预设切换：直接调用 RdSettingsTab 的公共链路（display 里绑定的 onChange 已挂在组件上）
const dropdown = findComponent({ rows: globalThis.__settingRows || [] }, 'Dropdown');
const presetDropdown = dropdown.find((c) => c.options.some(([v]) => v === 'scan'));
check('预设下拉含四个选项', !!presetDropdown && presetDropdown.options.length === 4, presetDropdown?.options.map((o) => o[0]).join(','));
presetDropdown.fire('flow');
await settle();
check('切换到 flow 后 preset=flow', plugin.settings.preset === 'flow', plugin.settings.preset);
check('flow 预设启用 F2', plugin.settings.features.beeline === true);
check('flow 预设关闭 F5', plugin.settings.features.bionic === false);
check('F2 独占：F5 span 全部清除', sizer.querySelectorAll('.rdx-bio').length === 0);
check('F2 时 body 无 bio-mode 镜像', window.document.body.getAttribute('data-rdx-bio-mode') === null);
check('设置项已持久化到 data.json', plugin.stored && plugin.stored.preset === 'flow');

const toggleBionic = plugin.commands.find((c) => c.id === 'toggle-bionic');
await toggleBionic.callback();
await settle();
// F2 处于开启态时 F5 被规则表锁定：toggle-bionic 必须被拦截，而不是「自动关掉 F2」（互斥语义为 blocked）
check(
  'toggle-bionic 在 F2 开启时被互斥拦截（bionic 仍为 false、preset 仍为 flow）',
  plugin.settings.features.bionic === false && plugin.settings.preset === 'flow',
  `bionic=${plugin.settings.features.bionic} preset=${plugin.settings.preset}`,
);
check(
  'toggle-bionic 被拦截时给出互斥原因提示',
  globalThis.__notices.some((m) => String(m).includes('F5') && (String(m).includes('互斥') || String(m).includes('不可用'))),
  globalThis.__notices.slice(-4).join(' | '),
);
// 关掉 F2 后再开 F5，验证拦截解除后链路正常
const toggleBeeline = plugin.commands.find((c) => c.id === 'toggle-beeline');
if (toggleBeeline) { await toggleBeeline.callback(); await settle(); }
await toggleBionic.callback();
await settle();
check('关闭 F2 后 toggle-bionic 可正常开启 F5 并置 custom', plugin.settings.features.bionic === true && plugin.settings.preset === 'custom', `bionic=${plugin.settings.features.bionic} preset=${plugin.settings.preset}`);
check('toggle-bionic 后 F5 重新落地', sizer.querySelectorAll('.rdx-bio').length > 0, String(sizer.querySelectorAll('.rdx-bio').length));

const slider = findComponent({ rows: globalThis.__settingRows || [] }, 'Slider').find((c) => Array.isArray(c.limits) && c.limits[0] === 0.2);
if (slider) {
  slider.fire(0.5);
  await settle();
  check('滑块改动写入 bionic.ratio', Math.abs(plugin.settings.bionic.ratio - 0.5) < 1e-6, String(plugin.settings.bionic.ratio));
} else {
  check('找到 F5 比例滑块', false);
}

const cycle = plugin.commands.find((c) => c.id === 'cycle-preset');
await cycle.callback();
await settle();
check('cycle-preset 推进到 scan', plugin.settings.preset === 'scan', plugin.settings.preset);
check('cycle-preset 后 F5+F4 均生效', plugin.settings.features.bionic && plugin.settings.features.focus);

// ---------------------------------------------------------------- A9：非法组合次
let illegal = 0;
const visit = (node) => {
  const f = plugin.settings.features;
  if (f.beeline && (f.pos || f.bionic)) illegal += 1;
  void node;
};
visit(null);
const presetDropdown2 = findComponent(tab, 'Dropdown').find((c) => c.options.length === 4);
['scan', 'decode', 'flow', 'custom'].forEach(() => {});
const cycleAgain = async (n) => {
  for (let i = 0; i < n; i += 1) {
    await cycle.callback();
    await settle(2);
    const f = plugin.settings.features;
    if (f.beeline && (f.pos || f.bionic)) illegal += 1;
  }
};
await cycleAgain(8);
void presetDropdown2;
check('A9：预设循环中非法组合次数为 0', illegal === 0, String(illegal));

// ---------------------------------------------------------------- 卸载还原（C9 / A2）
await plugin.onunload();
await settle();
check('onunload 后 DOM 逐字节还原', sizer.innerHTML === baselineInner, sizer.innerHTML.slice(0, 160));
check('onunload 后全文档无 data-rdx*', window.document.querySelectorAll('[data-rdx], [data-rdx-block], [data-rdx-dim], [data-rdx-focus], [data-rdx-peek], [data-rdx-bio-mode]').length === 0);
check('onunload 后 body 属性清空', window.document.body.attributes.length === 0, Array.from(window.document.body.attributes).map((a) => a.name).join(','));
check('onunload 后无残留包裹 span', window.document.querySelectorAll('span.rdx-bio, span.rdx-bio-b, span.rdx-bio-r').length === 0);

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.passed);
console.log(`\n集成冒烟：${results.length - failed.length}/${results.length} 通过`);
// 进入 run.mjs 统计口径：此前只打印通过率，无 TOTAL → 断言数在统计盲区。
console.log(`TOTAL=${results.length} PASS=${results.length - failed.length} FAIL=${failed.length}`);
if (failed.length > 0) {
  console.log('失败项：', failed.map((f) => f.name).join(' | '));
  process.exitCode = 1;
} else {
  console.log('INTEGRATION SMOKE OK');
}

function findComponent(root, ctorName) {
  const found = [];
  const ctor = window[ctorName];
  const seen = new WeakSet();
  const scan = (node) => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(scan); return; }
    const duck =
      (ctorName === 'Dropdown' && Array.isArray(node.options) && typeof node.fire === 'function') ||
      (ctorName === 'Slider' && Array.isArray(node.limits) && typeof node.fire === 'function') ||
      (ctorName === 'Toggle' && typeof node.setDisabled === 'function' && 'value' in node);
    if (duck) found.push(node);
    Object.keys(node).forEach((k) => {
      const v = node[k];
      if (v && typeof v === 'object' && k !== 'containerEl' && k !== 'app' && k !== 'plugin') scan(v);
    });
  };
  scan(root);
  void ctor;
  return found;
}
