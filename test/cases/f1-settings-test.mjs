import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.__settings = [];

// Obsidian 的 DOM 扩展（empty/createDiv/createEl/setText）在 jsdom 中补桩。
const EP = dom.window.Element.prototype;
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

const mod = await import('./f1-settings.bundle.mjs');
const unit = await import('./pos.bundle.mjs');

const pluginStub = {
  settings: unit.createDefaultSettings(),
  saveSettings: async () => {},
};
pluginStub.settings.features = { bionic: true, focus: true, beeline: false, pos: false, chunk: false };

const { RdSettingsTab } = mod;
const tab = new RdSettingsTab({}, pluginStub);
tab.containerEl.innerHTML = '';
tab.display();

const names = globalThis.__settings.map((s) => s.name).filter(Boolean);
const has = (kw) => names.some((n) => n.includes(kw));
const rows = [];
function check(desc, ok, detail = '') {
  rows.push({ desc, ok: !!ok, detail: String(detail) });
}

check('设置页成功渲染', names.length > 0, `共 ${names.length} 项：${names.join(' / ')}`);
check('存在 F1（词性高亮）功能开关行', has('词性'), names.filter((n) => n.includes('词性')).join(','));
check('存在 F1 着色范围设置', has('着色范围') || has('范围'), names.filter((n) => n.includes('范围')).join(','));
check('存在四类实词单独开关（名词/动词/形容词/副词）', ['名词', '动词', '形容词', '副词'].every((w) => has(w)), names.filter((n) => /名词|动词|形容词|副词/.test(n)).join(','));
check('存在标注功能词开关', has('功能词'), names.filter((n) => n.includes('功能词')).join(','));
check('F2/F3/F5/F4 旧配置区仍在', has('Beeline') || has('渐变') || has('意群') || has('聚焦') || has('加粗'), names.join(','));

let pass = 0;
let fail = 0;
for (const r of rows) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} :: ${r.desc}${r.detail ? ' :: ' + r.detail : ''}`);
  r.ok ? (pass += 1) : (fail += 1);
}
console.log(`\nTOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
