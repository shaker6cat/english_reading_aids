// F3 块级 VSTF 改造验收：统一重建 temp/ 下全部测试 bundle（不触碰插件安装目录、不跑 npm run build）。
// 覆盖：纯函数/特征模块（esm，external obsidian）+ 主入口/设置页（obsidian 以 stub 替换）。
import * as esbuild from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEV_ROOT = path.resolve(HERE, '..');
const SRC = path.join(DEV_ROOT, 'src');
const OUT = path.join(HERE, 'cases');
const absEntry = (e) => (path.isAbsolute(e) ? e : path.join(SRC, e));

// pos.bundle.mjs 由聚合入口 temp/pos-entry.ts 打包（F1 验收脚本依赖 loadAnalyzer / createDefaultSettings 等再导出）。
const MODULE_TARGETS = [
  [path.join(HERE, 'entries', 'pos-entry.ts'), 'pos.bundle.mjs'],
  ['lib/vstf.ts', 'vstf.bundle.mjs'],
  ['lib/planner.ts', 'planner.bundle.mjs'],
  ['lib/mutex.ts', 'mutex.bundle.mjs'],
  ['features/bionic.ts', 'bionic.bundle.mjs'],
  ['features/beeline.ts', 'beeline.bundle.mjs'],
  ['features/chunk.ts', 'chunk.bundle.mjs'],
  ['features/focus.ts', 'focus.bundle.mjs'],
  ['lib/dom.ts', 'dom.bundle.mjs'],
];

const COMMON = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  splitting: false,
  external: ['electron', '@codemirror/*', '@lezer/*'],
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"development"' },
};

for (const [entry, out] of MODULE_TARGETS) {
  await esbuild.build({
    ...COMMON,
    entryPoints: [absEntry(entry)],
    outfile: path.join(OUT, out),
    target: 'es2020',
    external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
  });
  console.log(`[build] ${entry} -> test/cases/${out}`);
}

// obsidian stub：覆盖 main.ts / settings.ts 实际导入的符号，并将 Setting 实例暴露给测试断言。
const STUB = `
export class Notice { constructor(msg, timeout) { this.message = msg; this.timeout = timeout; } hide() {} setMessage(m) { this.message = m; } }
export class MarkdownView { constructor(leaf) { this.leaf = leaf; this.file = null; this.mode = 'source'; } getMode() { return this.mode; } }
export class ItemView { constructor(leaf) { this.leaf = leaf; } }
export class View { constructor(leaf) { this.leaf = leaf; } }
export class TFile { constructor(p) { this.path = p; this.name = p; } }
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.commands = []; }
  addCommand(c) { this.commands.push(c); return c; }
  addSettingTab(t) { this.settingTab = t; return t; }
  registerMarkdownPostProcessor(cb) { this.postProcessor = cb; return cb; }
  registerEvent() {}
  registerDomEvent() {}
  registerInterval() { return 0; }
  async loadData() { return globalThis.__loadData ? globalThis.__loadData() : null; }
  async saveData(d) { globalThis.__saved = JSON.parse(JSON.stringify(d)); }
  onload() {}
  onunload() {}
}
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = document.createElement('div'); }
}
function chain(initial) {
  const target = { value: initial === undefined ? null : initial, options: [] };
  target.getValue = () => target.value;
  target.setValue = (v) => { target.value = v; return target; };
  // Obsidian 组件方法繁多（setDisabled / setDynamicTooltip / addOption ...），未知成员统一返回链式空实现。
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return () => target;
    },
  });
}
export class Setting {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.name = '';
    this.desc = '';
    // f1-settings-test 读 __settings，mutex/integration 系列读 __settingRows，两处同时登记。
    (globalThis.__settingRows || (globalThis.__settingRows = [])).push(this);
    (globalThis.__settings || (globalThis.__settings = [])).push(this);
  }
  setName(v) { this.name = String(v); return this; }
  setDesc(v) { this.desc = String(v); return this; }
  setHeading() { this.heading = true; return this; }
  setClass(c) { this.cls = c; return this; }
  setDisabled(v) { this.disabled = v; return this; }
  addToggle(cb) { this.kind = 'toggle'; this.comp = chain(false); if (cb) cb(this.comp); return this; }
  addSlider(cb) { this.kind = 'slider'; this.comp = chain(0); if (cb) cb(this.comp); return this; }
  addDropdown(cb) { this.kind = 'dropdown'; this.comp = chain(''); if (cb) cb(this.comp); return this; }
  addButton(cb) { this.kind = 'button'; this.comp = chain(); if (cb) cb(this.comp); return this; }
  addExtraButton(cb) { this.kind = 'extra'; this.comp = chain(); if (cb) cb(this.comp); return this; }
  addText(cb) { this.kind = 'text'; this.comp = chain(''); if (cb) cb(this.comp); return this; }
}
export class DropdownComponent {}
export class SliderComponent {}
export class ToggleComponent {}
export class ButtonComponent {}
export class TextComponent {}
export const Platform = { isDesktopApp: true, isMobile: false };
export function setIcon() {}
export function debounce(fn) { let t = 0; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), 0); }; }
const api = { Notice, MarkdownView, ItemView, View, TFile, Plugin, PluginSettingTab, Setting, Platform, setIcon, debounce };
export default api;
`;

const stubPlugin = {
  name: 'stub-obsidian',
  setup(b) {
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: STUB, loader: 'js' }));
  },
};

for (const [entry, out] of [
  ['main.ts', 'f1-main.bundle.mjs'],
  ['settings.ts', 'f1-settings.bundle.mjs'],
]) {
  await esbuild.build({
    ...COMMON,
    entryPoints: [absEntry(entry)],
    outfile: path.join(OUT, out),
    target: 'es2020',
    external: ['electron'],
    plugins: [stubPlugin],
  });
  console.log(`[build] ${entry} -> test/cases/${out}`);
}

console.log('[rebuild] all done');

// F1 回归脚本使用独立产物名（同一 entry 的两个别名）
const bip = path.join(OUT, 'bionic.bundle.mjs');
if (fs.existsSync(bip)) {
  fs.copyFileSync(bip, path.join(OUT, 'bionic-regress.bundle.mjs'));
  console.log('[build] bionic.bundle.mjs -> test/cases/bionic-regress.bundle.mjs (别名)');
}
console.log('[build] all done -> test/cases/');
console.log('TOTAL=' + (MODULE_TARGETS.length + 2));
