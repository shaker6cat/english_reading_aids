/**
 * 卸载清理用例（覆盖审计「7 项零覆盖」中的 onunload 清理）。
 *
 * 源码锚点：src/main.ts onunload()
 *   teardownAll → enabled=false → clearResidual → syncRoot → chunkSession.clear →
 *   noteContainers.clear → provider.clearCache + 置 null → statusEl/chunkBtnEl=null →
 *   engineDirty=false → settingsListeners.clear
 *
 * 断言目标：停用插件后容器内不留任何 rdx-* 结构与属性、会话态 / 容器表 / 缓存 /
 * DOM 引用 / 设置页订阅全部释放，且卸载后再触发 refresh 不抛错、不写回 DOM。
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
globalThis.NodeFilter = w.NodeFilter;
globalThis.requestAnimationFrame = w.requestAnimationFrame.bind(w);
globalThis.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);

const EP = w.Element.prototype;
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

const { default: PluginClass } = await import('./f1-main.bundle.mjs');

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail: String(detail) });
const settle = () => new Promise((r) => setTimeout(r, 40));

const TEXT = 'The committee reviewed every proposal carefully. She signed the final document.';
const RESIDUAL_ATTRS = ['data-rdx', 'data-rdx-bio-mode', 'data-rdx-dim', 'data-rdx-progressive'];

function makePane(text) {
  const view = document.createElement('div');
  view.className = 'markdown-preview-view';
  view.innerHTML = `<div class="markdown-preview-sizer"><p>${text}</p></div>`;
  document.body.appendChild(view);
  return { view, sizer: view.querySelector('.markdown-preview-sizer'), para: view.querySelector('p') };
}

async function makePlugin() {
  document.body.innerHTML = '';
  const ws = { on: () => ({ __ref: 1 }), offref: () => {}, getActiveViewOfType: () => null };
  const plugin = new PluginClass({ workspace: ws, vault: {} }, { id: 'english-reading', version: '0.0.0' });
  await plugin.onload();
  await settle();
  plugin.engineReprobeAt = Date.now();
  plugin.healthProbeAt = Date.now();
  plugin.getChunkProvider = () => ({ probe: async () => false });
  plugin.renderAll = async () => {};
  plugin.enabled = true;
  plugin.chunkEngine = 'rule';
  return plugin;
}

/* ---------------------------- 1) 卸载后 DOM 零残留 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT);
  p.settings.features = { ...p.settings.features, bionic: true, focus: true };
  p.settings.focus.progressive = true;
  p.syncRoot();
  p.chunkSession.set('a.md', true);
  await p.onPostProcess(A.para, { sourcePath: 'a.md' });
  await settle();

  check('1) DOM 清理', '卸载前确有切块结构与 body 属性（前置条件成立）', A.sizer.querySelectorAll('.rdx-vstf-line').length > 0 && document.body.getAttribute('data-rdx') === 'on', `lines=${A.sizer.querySelectorAll('.rdx-vstf-line').length} attr=${document.body.getAttribute('data-rdx')}`);

  await p.unload();
  await settle();

  check('1) DOM 清理', '卸载后容器内无切块行', A.sizer.querySelectorAll('.rdx-vstf-line').length === 0, `lines=${A.sizer.querySelectorAll('.rdx-vstf-line').length}`);
  check('1) DOM 清理', '卸载后容器内无任何 rdx-* 类', A.sizer.querySelectorAll('[class*="rdx-"]').length === 0, `n=${A.sizer.querySelectorAll('[class*="rdx-"]').length}`);
  check('1) DOM 清理', '卸载后原文逐字还原（只拆结构不改字）', A.sizer.textContent.replace(/\s+/g, ' ').trim() === TEXT, A.sizer.textContent);
  check(
    '1) DOM 清理',
    '卸载后 body 上的 rdx-* 属性全部移除',
    RESIDUAL_ATTRS.every((a) => document.body.getAttribute(a) === null),
    RESIDUAL_ATTRS.map((a) => `${a}=${document.body.getAttribute(a)}`).join(',')
  );
  check('1) DOM 清理', '卸载后生效态关闭', p.enabled === false, String(p.enabled));
}

/* ---------------------------- 2) 状态与引用释放 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT);
  p.chunkSession.set('a.md', true);
  await p.onPostProcess(A.para, { sourcePath: 'a.md' });
  await settle();

  let cacheCleared = 0;
  // 直接注入可观测 provider（不触达网络），验证 onunload 会真正调用 clearCache 并置 null
  p.chunkProvider = { clearCache: () => { cacheCleared += 1; } };
  check('2) 引用释放', '卸载前 provider 已存在（前置条件成立）', p.chunkProvider !== null, String(p.chunkProvider === null));

  let listenerFired = 0;
  p.subscribeSettings(() => {
    listenerFired += 1;
  });
  p.engineDirty = true;

  await p.unload();
  await settle();

  check('2) 引用释放', '卸载时释放 provider 缓存', cacheCleared === 1, `n=${cacheCleared}`);
  check('2) 引用释放', '卸载后 provider 置 null', p.chunkProvider === null, String(p.chunkProvider));
  check('2) 引用释放', '卸载后 chunkSession 清空', p.chunkSession.size === 0, `size=${p.chunkSession.size}`);
  check('2) 引用释放', '卸载后 noteContainers 清空', p.noteContainers.size === 0, `size=${p.noteContainers.size}`);
  check('2) 引用释放', '卸载后状态栏引用置 null', p.statusEl === null, String(p.statusEl));
  check('2) 引用释放', '卸载后 F3 按钮引用置 null', p.chunkBtnEl === null, String(p.chunkBtnEl));
  check('2) 引用释放', '卸载后待补排标记复位', p.engineDirty === false, String(p.engineDirty));
  check('2) 引用释放', '卸载后设置页订阅清空（不再持有回调）', p.settingsListeners.size === 0, `size=${p.settingsListeners.size}`);

  // 释放后广播不得再唤回调（避免卸载后仍调用已失效 UI）
  p.notifySettingsChanged();
  check('2) 引用释放', '卸载后广播不再唤醒旧订阅', listenerFired === 0, `fired=${listenerFired}`);
}

/* ---------------------------- 3) 卸载后幂等：再触发渲染不写回 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT);
  p.chunkSession.set('a.md', true);
  await p.onPostProcess(A.para, { sourcePath: 'a.md' });
  await settle();
  await p.unload();
  await settle();

  const htmlAfterUnload = A.sizer.innerHTML;
  let threw = null;
  try {
    p.refresh();
    await settle();
    await p.onPostProcess(A.para, { sourcePath: 'a.md' });
    await settle();
  } catch (err) {
    threw = err;
  }
  check('3) 幂等', '卸载后 refresh / onPostProcess 不抛错', threw === null, threw ? String(threw) : 'ok');
  check('3) 幂等', '卸载后不再写回任何 rdx-* 结构', A.sizer.innerHTML === htmlAfterUnload && A.sizer.querySelectorAll('[class*="rdx-"]').length === 0, `lines=${A.sizer.querySelectorAll('[class*="rdx-"]').length}`);
}

/* ---------------------------- 4) 宿主清理顺序（stub unload：先 onunload 再 LIFO） ---------------------------- */
{
  const host = { onCalls: [], offrefCalls: [] };
  const ws = {
    on: (name, cb) => {
      host.onCalls.push({ name, cb });
      return { __ref: 1 };
    },
    offref: (r) => host.offrefCalls.push(r),
    getActiveViewOfType: () => null,
  };
  document.body.innerHTML = '';
  const p = new PluginClass({ workspace: ws, vault: {} }, { id: 'english-reading', version: '0.0.0' });
  await p.onload();
  await settle();
  check('4) 顺序', 'onload 登记了清理回调（register）', (p.__cleanups || []).length >= 1, `n=${(p.__cleanups || []).length}`);

  await p.unload();
  await settle();
  check('4) 顺序', 'unload 后清理回调被执行（workspace.offref 被调用）', host.offrefCalls.length === 1, `n=${host.offrefCalls.length}`);
  check('4) 顺序', '清理队列执行后清空（不重复执行）', (p.__cleanups || []).length === 0, `n=${(p.__cleanups || []).length}`);
}

/* ---------------------------- 5) 源码锚点 ---------------------------- */
{
  const mainSrc = fs.readFileSync(path.join(DEV_ROOT, 'src', 'main.ts'), 'utf8');
  const body = /onunload\(\): void \{([\s\S]*?)\n  \}/.exec(mainSrc);
  const text = body ? body[1] : '';
  check('5) 源码锚点', 'onunload 调用 teardownAll', /this\.teardownAll\(\)/.test(text));
  check('5) 源码锚点', 'onunload 调用 clearResidual', /this\.clearResidual\(\)/.test(text));
  check('5) 源码锚点', 'onunload 清空 chunkSession', /this\.chunkSession\.clear\(\)/.test(text));
  check('5) 源码锚点', 'onunload 清空 noteContainers', /this\.noteContainers\.clear\(\)/.test(text));
  check('5) 源码锚点', 'onunload 释放 provider 并置 null', /this\.chunkProvider\.clearCache\(\)/.test(text) && /this\.chunkProvider = null;/.test(text));
  check('5) 源码锚点', 'onunload 清空 settingsListeners', /this\.settingsListeners\.clear\(\)/.test(text));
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
