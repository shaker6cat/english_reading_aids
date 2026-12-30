/**
 * active-leaf-change 事件用例（补齐审计「7 项零覆盖」中的事件缺口）。
 *
 * 源码锚点：src/main.ts:1279
 *   const ref = ws.on('active-leaf-change', () => this.onActiveLeafChange());
 *   this.register(() => ws.offref?.(ref));
 * —— 这是全插件唯一的工作区事件订阅（`workspace.on`），此前零覆盖。
 *
 * 覆盖四条路径：
 *   ① 注册路径：事件名正确、只注册一次、回调用在实例上；
 *   ② 触发路径：onActiveLeafChange 同步按钮/状态栏，并在阅读视图下补渲染当前笔记；
 *   ③ 清理路径：unload 后 offref 被调用，入参即 on 的返回值，且接收者（this）不丢；
 *   ④ 退化路径：宿主缺 on/offref 时不注册、不抛错（回退「点击时现算」）。
 *
 * 环境说明：使用 test/build-bundles.mjs 产出的 f1-main.bundle.mjs（obsidian 以 stub 替换）。
 * stub 已补齐 addStatusBarItem / addRibbonIcon / register / unload，使 onload 与卸载清理
 * 具备与真实宿主一致的语义（缺 register 时 this.register 抛错会被 catch 吞掉，清理路径假绿）。
 */
import { JSDOM } from 'jsdom';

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
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail });
const settle = () => new Promise((r) => setTimeout(r, 12));

/**
 * 构造一个可观测的 workspace：记录 on/offref 调用，并可切换「当前激活视图」。
 * getActiveViewOfType 用 `new ctor()` 实例化，保证 main.ts 侧 `view instanceof MarkdownView` 成立。
 */
function makeHost({ withOn = true, withOffref = true } = {}) {
  const host = {
    onCalls: [],
    offrefCalls: [],
    activeView: null,
  };
  const ws = {};
  const ref = { __ref: 'active-leaf-change-ref' };
  host.ref = ref;
  if (withOn) {
    ws.on = (name, cb) => {
      host.onCalls.push({ name, cb });
      return ref;
    };
  }
  if (withOffref) {
    ws.offref = function offref(r) {
      // 真实宿主 offref 内部依赖 this._，因此必须校验接收者未被解构剥离（E6）。
      host.offrefCalls.push({ ref: r, receiver: this });
    };
  }
  ws.getActiveViewOfType = (ctor) => {
    if (!host.activeView) return null;
    const view = new ctor();
    view.file = host.activeView.file;
    view.mode = host.activeView.mode;
    return view;
  };
  host.app = { workspace: ws, vault: {} };
  host.ws = ws;
  return host;
}

async function makePlugin(host) {
  document.body.innerHTML = '';
  const plugin = new PluginClass(host.app, { id: 'english-reading', version: '0.0.0' });
  await plugin.onload();
  await settle();
  // renderNote 只观察被调用与入参，不执行真实渲染（渲染链路另有 T1-chunk / T1-overlay 覆盖）。
  plugin.__renderCalls = [];
  plugin.renderNote = async (p) => {
    plugin.__renderCalls.push(p);
  };
  return plugin;
}

const fire = async (host) => {
  for (const c of host.onCalls) {
    if (c.name === 'active-leaf-change') c.cb();
  }
  await settle();
};

/* ---------------------------- ① 注册路径 ---------------------------- */
{
  const host = makeHost();
  const plugin = await makePlugin(host);
  const names = host.onCalls.map((c) => c.name);
  check('1) 注册路径', 'onload 期间调用 workspace.on 恰好一次', host.onCalls.length === 1, `n=${host.onCalls.length}`);
  check('1) 注册路径', '订阅事件名为 active-leaf-change', names[0] === 'active-leaf-change', names.join(','));
  check('1) 注册路径', '订阅回调为函数', typeof host.onCalls[0]?.cb === 'function', typeof host.onCalls[0]?.cb);
  check(
    '1) 注册路径',
    '清理回调已登记到 plugin.register（宿主 unload 时可执行）',
    (plugin.__cleanups || []).length >= 1,
    `cleanups=${(plugin.__cleanups || []).length}`
  );

  /* ---------------------------- ② 触发路径：按钮同步 ---------------------------- */
  // 2.1 非阅读视图（编辑态）：按钮应为禁用态
  host.activeView = { file: { path: 'note.md' }, mode: 'source' };
  plugin.chunkSession.set('note.md', true);
  await fire(host);
  const btn = plugin.chunkBtnEl;
  check(
    '2) 触发路径',
    '编辑视图下 F3 按钮为禁用态（aria-disabled=true + is-disabled）',
    !!btn && btn.getAttribute('aria-disabled') === 'true' && btn.classList.contains('is-disabled'),
    btn ? `aria=${btn.getAttribute('aria-disabled')} cls=${btn.className}` : 'no-btn'
  );

  // 2.2 切到阅读视图：按钮解禁，但本笔记会话未开 → 未开启态
  plugin.chunkSession.set('note.md', false);
  host.activeView = { file: { path: 'note.md' }, mode: 'preview' };
  await fire(host);
  check(
    '2) 触发路径',
    '切到阅读视图后按钮解禁（aria-disabled=false，去掉 is-disabled）',
    !!btn && btn.getAttribute('aria-disabled') === 'false' && !btn.classList.contains('is-disabled'),
    btn ? `aria=${btn.getAttribute('aria-disabled')} cls=${btn.className}` : 'no-btn'
  );
  check('2) 触发路径', '会话未开启时按钮文案为 F3', btn?.textContent === 'F3', btn?.textContent);

  // 2.3 会话开启：按钮高亮为已开启
  plugin.chunkSession.set('note.md', true);
  await fire(host);
  check(
    '2) 触发路径',
    '会话开启后按钮高亮（is-active + aria-pressed=true + 文案 F3 开）',
    !!btn && btn.classList.contains('is-active') && btn.getAttribute('aria-pressed') === 'true' && btn.textContent === 'F3 开',
    btn ? `cls=${btn.className} pressed=${btn.getAttribute('aria-pressed')} text=${btn.textContent}` : 'no-btn'
  );
  check(
    '2) 触发路径',
    '按钮 title 反映引擎与开启态（切叶后不残留旧文案）',
    !!btn && typeof btn.title === 'string' && btn.title.includes('已开启'),
    btn?.title
  );

  // 2.4 状态栏同步
  check(
    '2) 触发路径',
    '状态栏在切叶后同步为非空且含引擎标注',
    !!plugin.statusEl && typeof plugin.statusEl.textContent === 'string' && plugin.statusEl.textContent.includes('引擎'),
    plugin.statusEl?.textContent
  );

  // 2.5 会话关闭：按钮回到未开启
  plugin.chunkSession.set('note.md', false);
  await fire(host);
  check(
    '2) 触发路径',
    '会话关闭后按钮回到未开启态（is-active 移除、文案 F3）',
    !!btn && !btn.classList.contains('is-active') && btn.textContent === 'F3',
    btn ? `cls=${btn.className} text=${btn.textContent}` : 'no-btn'
  );

  /* ---------------------------- ③ 触发路径：补渲染 ---------------------------- */
  // 3.1 阅读视图 + 会话开启 → 应补渲染当前笔记
  plugin.chunkSession.set('note.md', true);
  plugin.__renderCalls.length = 0;
  await fire(host);
  check(
    '3) 补渲染联动',
    '阅读视图 + 会话开启时切叶触发 renderNote(当前笔记)',
    plugin.__renderCalls.length === 1 && plugin.__renderCalls[0] === 'note.md',
    `calls=${JSON.stringify(plugin.__renderCalls)}`
  );

  // 3.2 阅读视图 + 会话关闭 → 仍调用 renderNote（契约：会话判定下沉到 renderNote 内部，
  //     onActiveLeafChange 只负责「在阅读视图下有笔记就补一次渲染」）。
  plugin.chunkSession.set('note.md', false);
  plugin.__renderCalls.length = 0;
  await fire(host);
  check(
    '3) 补渲染联动',
    '会话关闭时仍调用 renderNote（会话判定在 renderNote 内部，事件层不做二次判断）',
    plugin.__renderCalls.length === 1 && plugin.__renderCalls[0] === 'note.md',
    `calls=${JSON.stringify(plugin.__renderCalls)}`
  );

  // 3.3 切到另一篇笔记 → renderNote 收到新路径（不残留上一笔记）
  plugin.chunkSession.set('note2.md', true);
  host.activeView = { file: { path: 'note2.md' }, mode: 'preview' };
  plugin.__renderCalls.length = 0;
  await fire(host);
  check(
    '3) 补渲染联动',
    '切到另一篇笔记时 renderNote 收到新笔记路径（不残留上一笔记）',
    plugin.__renderCalls.length === 1 && plugin.__renderCalls[0] === 'note2.md',
    `calls=${JSON.stringify(plugin.__renderCalls)}`
  );

  // 3.4 编辑视图 + 会话开启 → 不补渲染（F3 仅阅读视图生效）
  plugin.chunkSession.set('note.md', true);
  host.activeView = { file: { path: 'note.md' }, mode: 'source' };
  plugin.__renderCalls.length = 0;
  await fire(host);
  check(
    '3) 补渲染联动',
    '编辑视图下不触发 renderNote（F3 仅阅读视图生效）',
    plugin.__renderCalls.length === 0,
    `calls=${JSON.stringify(plugin.__renderCalls)}`
  );

  // 3.5 无激活笔记 → 不补渲染、不抛错
  host.activeView = null;
  plugin.__renderCalls.length = 0;
  let threw = null;
  try {
    await fire(host);
  } catch (err) {
    threw = err;
  }
  check('3) 补渲染联动', '无激活笔记时触发不抛错且不渲染', !threw && plugin.__renderCalls.length === 0, threw ? String(threw) : `calls=${plugin.__renderCalls.length}`);

  /* ---------------------------- ④ 清理路径 ---------------------------- */
  await plugin.unload();
  await settle();
  check('4) 清理路径', 'unload 后 workspace.offref 被调用恰好一次', host.offrefCalls.length === 1, `n=${host.offrefCalls.length}`);
  check(
    '4) 清理路径',
    'offref 入参即 ws.on 的返回值（注销的是同一个引用）',
    host.offrefCalls[0]?.ref === host.ref,
    `got=${JSON.stringify(host.offrefCalls[0]?.ref)} expect=${JSON.stringify(host.ref)}`
  );
  check(
    '4) 清理路径',
    'offref 接收者未被解构剥离（this 仍指向 workspace，E6 回归）',
    host.offrefCalls[0]?.receiver === host.ws,
    host.offrefCalls[0]?.receiver === host.ws ? 'this=workspace' : 'this-lost'
  );
  check('4) 清理路径', 'unload 后清理队列已清空（不重复执行）', (plugin.__cleanups || []).length === 0, `cleanups=${(plugin.__cleanups || []).length}`);
}

/* ---------------------------- ⑤ 退化路径 ---------------------------- */
{
  // 5.1 宿主无 offref：不得注册 on（否则无法注销），且 onload 不抛错
  const hostA = makeHost({ withOffref: false });
  let errA = null;
  let pluginA = null;
  try {
    pluginA = await makePlugin(hostA);
  } catch (err) {
    errA = err;
  }
  check('5) 退化路径', '宿主缺 offref 时 onload 不抛错', !errA, errA ? String(errA) : 'ok');
  check('5) 退化路径', '宿主缺 offref 时不注册 workspace.on（避免不可注销的订阅）', hostA.onCalls.length === 0, `n=${hostA.onCalls.length}`);
  check('5) 退化路径', '宿主缺 offref 时插件其余装配正常（状态栏存在）', !!pluginA?.statusEl, pluginA?.statusEl ? 'ok' : 'missing');

  // 5.2 宿主无 workspace.on：不得抛错
  const hostB = makeHost({ withOn: false });
  let errB = null;
  let pluginB = null;
  try {
    pluginB = await makePlugin(hostB);
  } catch (err) {
    errB = err;
  }
  check('5) 退化路径', '宿主缺 workspace.on 时 onload 不抛错', !errB, errB ? String(errB) : 'ok');
  check('5) 退化路径', '宿主缺 workspace.on 时无清理残留（cleanups 不含 offref 注销）', (pluginB?.__cleanups || []).length === 0, `cleanups=${(pluginB?.__cleanups || []).length}`);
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