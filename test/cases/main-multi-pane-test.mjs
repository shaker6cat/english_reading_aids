/**
 * 多窗格并发渲染用例（覆盖审计「7 项零覆盖」中的「多窗格并发 / 竞态」）。
 *
 * 断言目标：
 *   ① 并发独立性：两篇笔记同时渲染，F3 只作用于「本篇会话已开启」的那一篇，另一篇零残留；
 *   ② 容器绑定：每个容器各自绑定自己的 sourcePath，不互相串味；
 *   ③ 代次保护：渲染中途代次变化（切笔记 / 卸载 / 重新渲染）→ 在途写入必须被丢弃；
 *   ④ 单篇重建隔离：renderNote(A) 只动 A 的容器，B 的 DOM 一个字节都不动；
 *   ⑤ 反复并发不膨胀：同一容器多次渲染行数稳定（幂等）。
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
globalThis.NodeFilter = w.NodeFilter;
globalThis.requestAnimationFrame = w.requestAnimationFrame.bind(w);
globalThis.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);

// Obsidian 在 Element 上扩展的 DOM helper（applyChunk / focus 等模块会用到）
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

const TEXT_A = 'The committee reviewed every proposal carefully. She signed the final document.';
const TEXT_B = 'Students whose parents attended the meeting were asked to wait. The budget was approved.';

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
  // 离线确定性：不触达真实 /health（窗口占满 + probe 恒 false）
  plugin.engineReprobeAt = Date.now();
  plugin.healthProbeAt = Date.now();
  plugin.getChunkProvider = () => ({ probe: async () => false });
  plugin.renderAll = async () => {};
  plugin.enabled = true; // 绕过 features 全关导致的短路
  plugin.chunkEngine = 'rule';
  return plugin;
}

const lines = (sizer) => sizer.querySelectorAll('.rdx-vstf-line').length;

/* ---------------------------- 1) 并发独立性 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT_A);
  const B = makePane(TEXT_B);
  p.chunkSession.set('a.md', true);
  p.chunkSession.set('b.md', false);

  await Promise.all([
    p.onPostProcess(A.para, { sourcePath: 'a.md' }),
    p.onPostProcess(B.para, { sourcePath: 'b.md' }),
  ]);
  await settle();

  check('1) 并发独立', 'F3 已开启的笔记产生切块行', lines(A.sizer) > 0, `lines=${lines(A.sizer)}`);
  check('1) 并发独立', 'F3 未开启的笔记零切块行', lines(B.sizer) === 0, `lines=${lines(B.sizer)}`);
  check('1) 并发独立', '未开启笔记的原文一字不失', B.para.textContent === TEXT_B, B.para.textContent);
  check('1) 并发独立', '已开启笔记切块后文本逐字一致（只改结构不改字）', A.sizer.textContent.replace(/\s+/g, ' ').trim() === TEXT_A, A.sizer.textContent);

  check('1) 并发独立', '容器各自绑定自己的笔记路径（A）', p.containerPaths.get(A.sizer) === 'a.md', String(p.containerPaths.get(A.sizer)));
  check('1) 并发独立', '容器各自绑定自己的笔记路径（B）', p.containerPaths.get(B.sizer) === 'b.md', String(p.containerPaths.get(B.sizer)));
  check('1) 并发独立', 'noteContainers 记录了两篇笔记的容器', p.noteContainers.size === 2, `size=${p.noteContainers.size}`);
}

/* ---------------------------- 2) 代次保护：在途写入被丢弃 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT_A);
  p.chunkSession.set('a.md', true);

  const inflight = p.onPostProcess(A.para, { sourcePath: 'a.md' });
  // 渲染未完成时代次变化（等价于用户切笔记 / 触发整篇重建）
  p.renderEpoch += 1;
  await inflight;
  await settle();

  check('2) 代次保护', '代次失效后不再写入切块行（丢弃悬空写入）', lines(A.sizer) === 0, `lines=${lines(A.sizer)}`);
  check('2) 代次保护', '被丢弃的渲染不破坏原文', A.para.textContent === TEXT_A, A.para.textContent);

  // 反证：同一流程不再变更代次时必须真正落地，排除「本来就不渲染」的假绿
  const B = makePane(TEXT_B);
  p.chunkSession.set('b.md', true);
  await p.onPostProcess(B.para, { sourcePath: 'b.md' });
  await settle();
  check('2) 代次保护', '代次未变时同一流程正常落地（排除假绿）', lines(B.sizer) > 0, `lines=${lines(B.sizer)}`);
}

/* ---------------------------- 3) 单篇重建隔离 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT_A);
  const B = makePane(TEXT_B);
  p.chunkSession.set('a.md', true);
  p.chunkSession.set('b.md', true);
  await Promise.all([
    p.onPostProcess(A.para, { sourcePath: 'a.md' }),
    p.onPostProcess(B.para, { sourcePath: 'b.md' }),
  ]);
  await settle();

  const bHtmlBefore = B.sizer.innerHTML;
  const bLinesBefore = lines(B.sizer);
  check('3) 单篇隔离', '两篇同时开启时各自都有切块行', lines(A.sizer) > 0 && bLinesBefore > 0, `A=${lines(A.sizer)} B=${bLinesBefore}`);

  await p.renderNote('a.md');
  await settle();
  check('3) 单篇隔离', 'renderNote(A) 后 A 仍有切块行', lines(A.sizer) > 0, `lines=${lines(A.sizer)}`);
  check('3) 单篇隔离', 'renderNote(A) 完全不动 B 的 DOM（逐字节相同）', B.sizer.innerHTML === bHtmlBefore, `before=${bHtmlBefore.length} after=${B.sizer.innerHTML.length}`);
  check('3) 单篇隔离', 'renderNote(A) 不改变 B 的切块行数', lines(B.sizer) === bLinesBefore, `before=${bLinesBefore} after=${lines(B.sizer)}`);
}

/* ---------------------------- 4) 反复并发不膨胀 ---------------------------- */
{
  const p = await makePlugin();
  const A = makePane(TEXT_A);
  p.chunkSession.set('a.md', true);
  await p.onPostProcess(A.para, { sourcePath: 'a.md' });
  await settle();
  const first = lines(A.sizer);

  for (let i = 0; i < 3; i += 1) {
    await p.onPostProcess(A.para, { sourcePath: 'a.md' });
  }
  await settle();
  check('4) 幂等', '同一容器重复渲染行数稳定（不膨胀）', lines(A.sizer) === first, `first=${first} now=${lines(A.sizer)}`);
  check('4) 幂等', '重复渲染后文本仍逐字一致', A.sizer.textContent.replace(/\s+/g, ' ').trim() === TEXT_A, A.sizer.textContent);

  // 并发两篇同时反复渲染，互不影响
  const B = makePane(TEXT_B);
  p.chunkSession.set('b.md', true);
  await Promise.all([p.onPostProcess(A.para, { sourcePath: 'a.md' }), p.onPostProcess(B.para, { sourcePath: 'b.md' })]);
  await settle();
  check('4) 幂等', '并发渲染后 A 行数仍稳定', lines(A.sizer) === first, `first=${first} now=${lines(A.sizer)}`);
  check('4) 幂等', '并发渲染后 B 正常产出切块行', lines(B.sizer) > 0, `lines=${lines(B.sizer)}`);
  check('4) 幂等', '并发渲染后两篇文本均逐字一致', A.sizer.textContent.replace(/\s+/g, ' ').trim() === TEXT_A && B.sizer.textContent.replace(/\s+/g, ' ').trim() === TEXT_B);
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
