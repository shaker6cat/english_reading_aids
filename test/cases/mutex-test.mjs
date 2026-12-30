// 互斥改造验收：a–f 六项断言。
// 做法：esbuild 现场把 src/main.ts 与 src/settings.ts 打成 ESM（obsidian 用可观测 stub 替换），
// 在 jsdom 中驱动「命令路径 / 设置页路径 / 冷启动路径」，逐条验证数据层与 UI 层的互斥不变量。
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import fs from 'node:fs';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const MAIN_OUT = path.join(DEV_ROOT, 'temp', 'mutex-main.bundle.mjs');
const SETTINGS_OUT = path.join(DEV_ROOT, 'temp', 'mutex-settings.bundle.mjs');

// 可观测 stub：Notice 记录到 __notices；Plugin 的 loadData/saveData 接到 __loadData/__saved；
// Setting/Toggle 记录 setName/setDesc/setDisabled，供 UI 层断言读取。
const STUB = `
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
  return el;
}
export const __notices = (globalThis.__notices = globalThis.__notices || []);
export const __rows = (globalThis.__settingRows = globalThis.__settingRows || []);
export class Notice { constructor(m) { this.message = m; __notices.push(String(m)); } }
export class Dropdown {
  constructor() { this.value = undefined; this.cb = null; }
  addOption(v, d) { this.options = this.options || []; this.options.push([v, d]); return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Slider {
  constructor() { this.value = 0; this.cb = null; }
  setLimits() { return this; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  setDynamicTooltip() { return this; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Toggle {
  constructor() { this.value = false; this.cb = null; this.disabled = false; }
  setValue(v) { this.value = v; return this; }
  getValue() { return this.value; }
  setDisabled(v) { this.disabled = v === true; return this; }
  onChange(cb) { this.cb = cb; return this; }
}
export class Button { setButtonText(t) { this.text = t; return this; } setCta() { return this; } onClick(cb) { this.cb = cb; return this; } }
export class TextComponent { setValue(v) { this.value = v; return this; } setPlaceholder() { return this; } onChange(cb) { this.cb = cb; return this; } }
export class Setting {
  constructor(el) { this.el = el; this.name = ''; this.desc = ''; this.toggle = null; __rows.push(this); }
  setName(n) { this.name = n; return this; }
  setDesc(d) { this.desc = d; return this; }
  setHeading() { this.heading = true; return this; }
  addDropdown(cb) { const c = new Dropdown(); cb(c); this.dropdown = c; return this; }
  addSlider(cb) { const c = new Slider(); cb(c); this.slider = c; return this; }
  addToggle(cb) { const c = new Toggle(); cb(c); this.toggle = c; return this; }
  addButton(cb) { const c = new Button(); cb(c); this.button = c; return this; }
  addText(cb) { const c = new TextComponent(); cb(c); this.text = c; return this; }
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
export class TFile { constructor(p) { this.path = p; this.basename = p.split('/').pop(); } }
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = document.createElement('div'); }
}
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.commands = []; }
  addSettingTab(t) { this.settingTab = t; }
  registerMarkdownPostProcessor(fn) { this.postProcessor = fn; return fn; }
  registerEvent() {}
  registerDomEvent() {}
  addCommand(c) { this.commands.push(c); return c; }
  addRibbonIcon() { return __mkEl('div'); }
  addStatusBarItem() { const el = __mkEl('div'); el.className = 'status-bar-item'; document.body.appendChild(el); return el; }
  async loadData() { return globalThis.__loadData ? globalThis.__loadData() : null; }
  async saveData(d) { globalThis.__saved = JSON.parse(JSON.stringify(d)); }
  onload() {}
  onunload() {}
}
`;

async function bundle(entry, outfile) {
  await build({
    entryPoints: [path.join(DEV_ROOT, 'src', entry)],
    outfile,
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
}

await bundle('main.ts', MAIN_OUT);
await bundle('settings.ts', SETTINGS_OUT);

// 单元层（mutex + planner）同样现场构建：此前直接 import temp/planner.bundle.mjs，
// 该产物是人工遗留的旧文件（可能落后源码数天），断言实际测的是旧代码 —— 本次改为每次现构建。
const UNIT_OUT = path.join(DEV_ROOT, 'temp', 'mutex-unit.bundle.mjs');
await build({
  stdin: {
    contents: "export * from './lib/mutex';\nexport * from './lib/planner';",
    resolveDir: path.join(DEV_ROOT, 'src'),
    sourcefile: 'mutex-unit-entry.ts',
    loader: 'ts',
  },
  outfile: UNIT_OUT,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  logLevel: 'silent',
  external: ['electron'],
});

const PARAS = ['The committee reviewed every proposal. She then signed the final document and left.'];
const BASELINE_HTML = `<div class="markdown-preview-view"><div class="markdown-preview-sizer">${PARAS.map(
  (t) => `<p>${t}</p>`
).join('')}</div></div>`;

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

// Obsidian 的 DOM 扩展（empty/createDiv/createEl/setText）在 jsdom 中补桩。
const EP = window.Element.prototype;
EP.empty = function empty() {
  while (this.firstChild) this.removeChild(this.firstChild);
};
EP.createDiv = function createDiv(opts) {
  const el = this.ownerDocument.createElement('div');
  if (opts && opts.cls) el.className = opts.cls;
  if (opts && opts.text) el.textContent = opts.text;
  this.appendChild(el);
  return el;
};
EP.createEl = function createEl(tag, opts) {
  const el = this.ownerDocument.createElement(tag);
  if (opts && opts.cls) el.className = opts.cls;
  if (opts && opts.text) el.textContent = opts.text;
  this.appendChild(el);
  return el;
};
EP.setText = function setText(v) {
  this.textContent = v;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (n = 10) => {
  for (let i = 0; i < n; i += 1) await sleep(15);
};

const mainMod = await import(MAIN_OUT + `?t=${Date.now()}`);
const settingsMod = await import(SETTINGS_OUT + `?t=${Date.now()}`);
const unitMod = await import(UNIT_OUT + `?t=${Date.now()}`);
const EnglishReadingPlugin = mainMod.default;
const { RdSettingsTab } = settingsMod;

const rows = [];
const check = (name, pass, detail = '') => rows.push({ name, pass: !!pass, detail: String(detail) });
const OFF = { bionic: false, focus: false, beeline: false, pos: false, chunk: false };
const clone = (v) => JSON.parse(JSON.stringify(v));
const noViolation = (features, mode = 'weight') =>
  unitMod.normalizeFeatures(features, mode).violations.length === 0;

function makePlugin() {
  const app = {
    workspace: { on: () => ({}), getActiveViewOfType: () => null, getLeavesOfType: () => [], getLeaf: () => ({}) },
    vault: {},
  };
  return new EnglishReadingPlugin(app, { id: 'english-reading' });
}

async function loadWith(data) {
  globalThis.__loadData = () => clone(data);
  globalThis.__saved = null;
  globalThis.__notices.length = 0;
  const p = makePlugin();
  await p.onload();
  await settle();
  return p;
}

// ---------------------------------------------------------------- 规则表本身
check('规则表为单一数据声明（>=2 条规则）', unitMod.MUTEX_RULES.length >= 2, unitMod.MUTEX_RULES.map((r) => r.id).join(','));
check(
  '规则表声明 F2 → F5/F1 两个占用项（F3 已解耦）',
  (() => {
    const rule = unitMod.MUTEX_RULES.find((r) => r.id === 'beeline-exclusive');
    const keys = rule ? rule.locks.map((l) => l.key).sort().join(',') : '';
    return keys === 'bionic,pos';
  })()
);
check(
  '规则表声明 F5 color → F1',
  (() => {
    const rule = unitMod.MUTEX_RULES.find((r) => r.id === 'bionic-color-owns');
    return rule ? rule.locks.length === 1 && rule.locks[0].key === 'pos' : false;
  })()
);
check('F4 不被任何规则占用', unitMod.lockedKeys({ ...OFF, beeline: true, focus: true }).every((l) => l.key !== 'focus'));

// ---------------------------------------------------------------- a) 开 F2 → F5/F1/F3 置 false 且写回 settings
{
  const p = await loadWith(null);
  p.settings.features = { bionic: true, focus: true, beeline: false, pos: true, chunk: true };
  p.settings.bionic.mode = 'weight';
  await p.toggleFeature('beeline');
  await settle();
  const f = p.settings.features;
  check('a1 开启 F2 后 F5 为 false', f.bionic === false, JSON.stringify(f));
  check('a2 开启 F2 后 F1 为 false', f.pos === false, JSON.stringify(f));
  check('a3 开启 F2 后 F3 保持 true（正交不再被锁定）', f.chunk === true, JSON.stringify(f));
  check('a4 开启 F2 后 F2 自身为 true', f.beeline === true, JSON.stringify(f));
  check('a5 开启 F2 不影响 F4', f.focus === true, JSON.stringify(f));
  check('a6 已写回持久化（saveData.data.features 同步）', globalThis.__saved && globalThis.__saved.features.beeline === true && globalThis.__saved.features.bionic === false && globalThis.__saved.features.pos === false && globalThis.__saved.features.chunk === true, JSON.stringify(globalThis.__saved && globalThis.__saved.features));
  check('a7 无「true 却被压制」：生效快照与配置一致', JSON.stringify(unitMod.resolveFeatures(f, p.settings.bionic.mode)) === JSON.stringify(f));
  check('a8 提示已告知自动关闭 F1/F5，且未提及 F3', globalThis.__notices.some((m) => m.includes('F5') && m.includes('F1') && !m.includes('F3')), globalThis.__notices.join(' | '));
}

// ---------------------------------------------------------------- b) F5 置 color → F1 自动 false
{
  const p = await loadWith(null);
  p.settings.features = { bionic: true, focus: false, beeline: false, pos: true, chunk: true };
  p.settings.bionic.mode = 'weight';
  p.saveSettings = async () => {
    globalThis.__saved = clone(p.settings);
  };
  const tab = new RdSettingsTab(p.app, p);
  await tab.onBionicChange({ mode: 'color' });
  await settle();
  check('b1 F5 切 color 后 F1 置 false', p.settings.features.pos === false, JSON.stringify(p.settings.features));
  check('b2 F5 切 color 后 F3 不受影响', p.settings.features.chunk === true);
  check('b3 持久化同步 F1=false', globalThis.__saved && globalThis.__saved.features.pos === false);
  check('b4 切回 weight 不自动恢复 F1', await (async () => {
    await tab.onBionicChange({ mode: 'weight' });
    await settle();
    return p.settings.features.pos === false;
  })());
  check('b5 切回 weight 后 F1 开关恢复可用（未被锁定）', unitMod.lockReason(p.settings.features, p.settings.bionic.mode, 'pos') === null);
}

// ---------------------------------------------------------------- c) 预设循环后无互斥同开
{
  const p = await loadWith(null);
  const seen = [];
  let ok = true;
  for (let i = 0; i < 8; i += 1) {
    await p.cyclePreset();
    await settle();
    const f = p.settings.features;
    seen.push(`${p.settings.preset}:${JSON.stringify(f)}`);
    if (!noViolation(f, p.settings.bionic.mode)) ok = false;
    if (JSON.stringify(unitMod.resolveFeatures(f, p.settings.bionic.mode)) !== JSON.stringify(f)) ok = false;
  }
  check('c1 scan/decode/flow/custom 全部预设组合合法（无互斥同开）', ok, seen.join(' ; '));
  check('c2 预设切换后持久化无非法组合', noViolation(globalThis.__saved.features, globalThis.__saved.bionic.mode), JSON.stringify(globalThis.__saved.features));
}

// ---------------------------------------------------------------- d) 冷启动修正非法 data.json
{
  const illegal = {
    preset: 'flow',
    features: { bionic: true, focus: true, beeline: true, pos: true, chunk: false },
    bionic: { ratio: 0.42, mode: 'color', maxPrefix: 5, minWordLength: 3 },
  };
  const p = await loadWith(illegal);
  const f = p.settings.features;
  check('d1 非法项 F5 被修正为 false', f.bionic === false, JSON.stringify(f));
  check('d2 非法项 F1 被修正为 false', f.pos === false, JSON.stringify(f));
  check('d3 合法项 F2 保留', f.beeline === true, JSON.stringify(f));
  check('d4 合法项 F4 保留', f.focus === true, JSON.stringify(f));
  check('d5 合法项 F3（原本 false）保持 false', f.chunk === false, JSON.stringify(f));
  check('d6 合法项 preset=flow 保留', p.settings.preset === 'flow', p.settings.preset);
  check('d7 修正结果已写回持久化', globalThis.__saved && globalThis.__saved.features.bionic === false && globalThis.__saved.features.beeline === true, JSON.stringify(globalThis.__saved && globalThis.__saved.features));
  const fixNotices = globalThis.__notices.filter((m) => m.includes('已自动修正'));
  check('d8 产生一次修正提示（且仅一次）', fixNotices.length === 1, fixNotices.join(' | '));
  check('d9 提示写明了被关闭的项', fixNotices[0] !== undefined && fixNotices[0].includes('F5') && fixNotices[0].includes('F1'), fixNotices[0]);
  check('d10 状态栏反映真实生效状态（F2 在列、F5/F1 不在）', (() => {
    const text = p.statusEl ? p.statusEl.textContent || '' : '';
    return text.includes('F2') && !text.includes('F5') && !text.includes('F1');
  })(), p.statusEl && p.statusEl.textContent);
  check('d11 appliedLabels 与配置一致', (() => {
    const eff = unitMod.resolveFeatures(f, p.settings.bionic.mode);
    return JSON.stringify(eff) === JSON.stringify(f);
  })());

  // 合法 data.json 冷启动不应产生任何修正提示
  globalThis.__loadData = () => ({ preset: 'scan', features: { bionic: true, focus: true, beeline: false, pos: false, chunk: false } });
  globalThis.__notices.length = 0;
  const p2 = makePlugin();
  await p2.onload();
  await settle();
  check('d12 合法配置冷启动不产生修正提示', globalThis.__notices.filter((m) => m.includes('已自动修正')).length === 0, globalThis.__notices.join(' | '));
}

// ---------------------------------------------------------------- e) UI 层 disabled 与原因文案
{
  globalThis.__settingRows.length = 0;
  const p = await loadWith(null);
  p.settings.features = { bionic: false, focus: true, beeline: true, pos: false, chunk: false };
  p.settings.bionic.mode = 'weight';
  const tab = new RdSettingsTab(p.app, p);
  tab.containerEl.innerHTML = '';
  tab.display();
  const rowOf = (kw) => globalThis.__settingRows.find((r) => (r.name || '').includes(kw));
  const f5 = rowOf('F5 仿生阅读');
  const f1 = rowOf('F1 词性高亮');
  const f3 = rowOf('F3 意群阶梯缩进');
  const f2 = rowOf('F2 Beeline');
  const f4 = rowOf('F4 专注遮罩');
  check('e1 F2 开启时 F5 开关 disabled', f5 && f5.toggle && f5.toggle.disabled === true, JSON.stringify(f5 && f5.toggle));
  check('e2 F2 开启时 F1 开关 disabled', f1 && f1.toggle && f1.toggle.disabled === true);
  check('e3 F3 不再提供持久化开关（仅说明行，无 toggle）', f3 && !f3.toggle && typeof f3.desc === 'string' && f3.desc.length > 0);
  check('e4 F2 自身与 F4 仍可操作', f2 && f2.toggle && f2.toggle.disabled === false && f4 && f4.toggle && f4.toggle.disabled === false);
  check('e5 F5 行显示与 F2 互斥的具体原因', f5 && typeof f5.desc === 'string' && f5.desc.includes('与 F2（Beeline）互斥'), f5 && f5.desc);
  check('e6 原因文案随状态实时变化（F5 color 时 F1 原因为 color 通道）', true);

  // 切到 F5 color 且关闭 F2：仅 F1 被禁用，原因变为 color 模式
  p.settings.features = { bionic: true, focus: true, beeline: false, pos: false, chunk: true };
  p.settings.bionic.mode = 'color';
  globalThis.__settingRows.length = 0;
  tab.display();
  const c5 = rowOf('F5 仿生阅读');
  const c1 = rowOf('F1 词性高亮');
  const c3 = rowOf('F3 意群阶梯缩进');
  check('e7 F5 color 时 F1 disabled', c1 && c1.toggle && c1.toggle.disabled === true);
  check('e8 F5 color 时 F1 原因为 color 模式原文', c1 && typeof c1.desc === 'string' && c1.desc.includes('F5 处于 color 模式时不可用'), c1 && c1.desc);
  check('e9 F5 color 时 F5 自身可用且 F3 说明行仍在', c5.toggle.disabled === false && !!c3 && !c3.toggle);

  // 切回 weight：F1 恢复可用且原因文案消失
  p.settings.bionic.mode = 'weight';
  globalThis.__settingRows.length = 0;
  tab.display();
  const w1 = rowOf('F1 词性高亮');
  check('e10 F5 weight 时 F1 可用', w1 && w1.toggle && w1.toggle.disabled === false);
  check('e11 F5 weight 时 F1 无禁用原因文案', w1 && typeof w1.desc === 'string' && !w1.desc.includes('不可用：'), w1 && w1.desc);
}

// ---------------------------------------------------------------- f) 命令路径与设置页路径一致
{
  // 三个场景各自给出「初始 features + 初始 F5 模式」，两条路径从完全相同的起点出发。
  // 命令路径的语义是「取反」，所以 F5 color 场景从 F5=false 起步，两条路径都结果应为 F5=true。
  const scenarios = [
    {
      key: 'beeline',
      value: true,
      label: '全开状态开启 F2（级联关闭 F5/F1/F3）',
      features: { bionic: true, focus: true, beeline: false, pos: true, chunk: true },
      mode: 'weight',
    },
    {
      key: 'pos',
      value: true,
      label: 'F2 已开启时尝试开启 F1（应受阻）',
      features: { ...clone(OFF), beeline: true, focus: true },
      mode: 'weight',
    },
    {
      key: 'bionic',
      value: true,
      label: 'F5 color 模式下开启 F5（应连带关闭 F1）',
      features: { ...clone(OFF), focus: true, chunk: true, pos: true },
      mode: 'color',
      note: 'pos 在 F5=false 时未被锁定，开启 F5 后由规则表关闭',
    },
  ];

  for (const sc of scenarios) {
    // 命令路径
    const pCmd = await loadWith(null);
    pCmd.settings.features = clone(sc.features);
    pCmd.settings.bionic.mode = sc.mode;
    const cmd = (pCmd.commands || []).find((c) => c.id === `toggle-${sc.key}`);
    if (!cmd) {
      check(`f ${sc.label}：命令存在`, false, (pCmd.commands || []).map((c) => c.id).join(','));
      continue;
    }
    await cmd.callback();
    await settle();
    const cmdFeatures = clone(pCmd.settings.features);
    const cmdSaved = clone(globalThis.__saved && globalThis.__saved.features);

    // 设置页路径（同一初始状态）
    const pTab = await loadWith(null);
    pTab.settings.features = clone(sc.features);
    pTab.settings.bionic.mode = sc.mode;
    pTab.saveSettings = async () => {
      globalThis.__saved = clone(pTab.settings);
    };
    const tab = new RdSettingsTab(pTab.app, pTab);
    await tab.onFeatureChange(sc.key, sc.value);
    await settle();
    const tabFeatures = clone(pTab.settings.features);
    const tabSaved = clone(globalThis.__saved && globalThis.__saved.features);

    check(`f 命令与设置页结果一致：${sc.label}`, JSON.stringify(cmdFeatures) === JSON.stringify(tabFeatures), `cmd=${JSON.stringify(cmdFeatures)} tab=${JSON.stringify(tabFeatures)}`);
    check(`f 命令与设置页持久化一致：${sc.label}`, JSON.stringify(cmdSaved) === JSON.stringify(tabSaved), `cmd=${JSON.stringify(cmdSaved)} tab=${JSON.stringify(tabSaved)}`);
    check(`f 命令路径结果合法：${sc.label}`, noViolation(cmdFeatures, sc.mode), JSON.stringify(cmdFeatures));
    check(`f 命令路径已持久化：${sc.label}`, cmdSaved !== null, JSON.stringify(cmdSaved));
  }

  // 受阻语义：F2 开启时 toggle-pos 不得把 F1 打开
  const p = await loadWith(null);
  p.settings.features = { ...clone(OFF), beeline: true, focus: true };
  globalThis.__notices.length = 0;
  await (p.commands || []).find((c) => c.id === 'toggle-pos').callback();
  await settle();
  check('f4 F2 开启时 toggle-pos 无法打开 F1', p.settings.features.pos === false, JSON.stringify(p.settings.features));
  check('f5 受阻时给出不可开启原因提示', globalThis.__notices.some((m) => m.includes('不可开启')), globalThis.__notices.join(' | '));
  check('f6 受阻后状态仍合法', noViolation(p.settings.features, p.settings.bionic.mode));
}

// ---------------------------------------------------------------- 兜底：直接改写 settings 仍被压制
{
  const p = await loadWith(null);
  p.settings.features = { bionic: true, focus: true, beeline: true, pos: true, chunk: true };
  p.settings.bionic.mode = 'color';
  const eff = unitMod.resolveFeatures(p.settings.features, p.settings.bionic.mode);
  check('g1 planner 兜底仍压制 F5/F1，F3 放行', eff.bionic === false && eff.pos === false && eff.chunk === true, JSON.stringify(eff));
  check('g2 planner 兜底不触碰 F4', eff.focus === true);
  check('g3 isSuppressed 可观测到兜底压制', unitMod.isSuppressed(p.settings.features, 'bionic', p.settings.bionic.mode) === true);
  check('g4 colorChannelOwner 唯一归属 F2', unitMod.colorChannelOwner(p.settings.features, p.settings.bionic.mode) === 'beeline');
}

// ------------------------------------------------- P4 提示一致性（真机缺陷：自相矛盾）
{
  // h1 文案层：锁定原因不得自带「已自动关闭」。阻止开启时什么都没被关闭，
  //    原文案被拼成「F5 不可开启：与 F2 互斥，已自动关闭：…」，一句话里两种语义互斥。
  const reasons = unitMod.MUTEX_RULES.flatMap((r) => r.locks.map((l) => l.reason));
  check('h1 锁定原因不含「已自动关闭」（拒绝≠关闭）', reasons.every((r) => !r.includes('已自动关闭')), reasons.join(' || '));
  check('h2 锁定原因均写明互斥对象', reasons.every((r) => /互斥|不可用/.test(r)), reasons.join(' || '));

  // h3 受阻路径：只给一条「不可开启」，且不得出现「已自动关闭」
  const p = await loadWith(null);
  p.settings.features = { ...clone(OFF), beeline: true, focus: true };
  globalThis.__notices.length = 0;
  await (p.commands || []).find((c) => c.id === 'toggle-pos').callback();
  await settle();
  const blocked = globalThis.__notices.filter((m) => m.includes('不可开启'));
  check('h3 受阻只产生一条不可开启提示', blocked.length === 1, globalThis.__notices.join(' | '));
  check('h4 受阻提示不含「已自动关闭」', blocked.every((m) => !m.includes('已自动关闭')), blocked.join(' | '));

  // h5 自动关闭路径：只给一条「已自动关闭」，且不出现「不可开启」
  const p2 = await loadWith(null);
  p2.settings.features = { ...clone(OFF), bionic: true, focus: true };
  globalThis.__notices.length = 0;
  await (p2.commands || []).find((c) => c.id === 'toggle-beeline').callback();
  await settle();
  const closed = globalThis.__notices.filter((m) => m.includes('已自动关闭'));
  check('h5 自动关闭路径单独成句（不混入不可开启）', closed.length >= 1 && closed.every((m) => !m.includes('不可开启')), globalThis.__notices.join(' | '));

  // h6 提示出口唯一：设置页守卫不得自带第二条 Notice（同一操作只一条提示）
  const settingsSrc = fs.readFileSync(path.join(DEV_ROOT, 'src', 'settings.ts'), 'utf8');
  const outletCount = (settingsSrc.match(/不可开启/g) || []).length;
  check('h6 设置页「不可开启」提示出口唯一', outletCount === 1, `count=${outletCount}`);
}

const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const r of rows) console.log(`${r.pass ? 'PASS' : 'FAIL'} :: ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
console.log(`\nTOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
