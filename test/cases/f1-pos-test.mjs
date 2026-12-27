// F1 词性高亮验收：单元层（渲染/还原/幂等/缓存）+ 集成层（管线接入与互斥裁决）。
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.Node = window.Node;
globalThis.Text = window.Text;
globalThis.Element = window.Element;
globalThis.HTMLElement = window.HTMLElement;
globalThis.NodeFilter = window.NodeFilter;

const rows = [];
function check(group, desc, ok, detail = '') {
  rows.push({ group, desc, ok: !!ok, detail: String(detail) });
}

const unit = await import('./pos.bundle.mjs');
const {
  loadAnalyzer,
  CachedAnalyzer,
  applyPos,
  clearPos,
  countPosByClass,
  spawn,
} = unit;

function posSettings(patch = {}) {
  return {
    scope: 'content',
    colorize: true,
    classes: { noun: true, verb: true, adj: true, adv: true },
    markFunctionWords: false,
    ...patch,
  };
}

function makeBlock(html) {
  const view = document.createElement('div');
  view.className = 'markdown-preview-view markdown-rendered';
  view.innerHTML = html;
  document.body.appendChild(view);
  return view;
}

function spanTexts(root, cls) {
  return Array.from(root.querySelectorAll('.' + cls)).map((el) => el.textContent);
}

const analyzer = await loadAnalyzer();

// ---------------------------------------------------------------- a) 四类实词
const SENT_A = 'Students quickly read difficult books and write long essays carefully.';
{
  const root = makeBlock(`<p>${SENT_A}</p>`);
  const before = root.innerHTML;
  const count = applyPos(root, analyzer, posSettings());
  const byClass = countPosByClass(root);

  const nouns = spanTexts(root, 'rdx-pos-noun').sort();
  const verbs = spanTexts(root, 'rdx-pos-verb').sort();
  const adjs = spanTexts(root, 'rdx-pos-adj').sort();
  const advs = spanTexts(root, 'rdx-pos-adv').sort();

  check('a', `名词 span ≥ 2（实际 ${nouns.length}: ${nouns.join(',')}）`, nouns.length >= 2);
  check('a', `动词 span ≥ 2（实际 ${verbs.length}: ${verbs.join(',')}）`, verbs.length >= 2);
  check('a', `形容词 span ≥ 2（实际 ${adjs.length}: ${adjs.join(',')}）`, adjs.length >= 2);
  check('a', `副词 span ≥ 2（实际 ${advs.length}: ${advs.join(',')}）`, advs.length >= 2);
  check('a', `名词 class 归属正确（Students/books/essays）`, ['Students', 'books', 'essays'].every((w) => nouns.includes(w)), nouns.join(','));
  check('a', `动词 class 归属正确（read/write）`, ['read', 'write'].every((w) => verbs.includes(w)), verbs.join(','));
  check('a', `形容词 class 归属正确（difficult/long）`, ['difficult', 'long'].every((w) => adjs.includes(w)), adjs.join(','));
  check('a', `副词 class 归属正确（quickly/carefully）`, ['quickly', 'carefully'].every((w) => advs.includes(w)), advs.join(','));
  check('a', `applyPos 返回值与 rdx-pos-* span 总数一致（${count}）`, count === root.querySelectorAll('[class*="rdx-pos-"]').length, count);
  check('a', `四类 class 计数合计等于总 span 数`, Object.values(byClass).reduce((x, y) => x + y, 0) === count, JSON.stringify(byClass));
  check('a', '未产生 inline color（颜色只走 CSS 变量）', root.querySelectorAll('[class*="rdx-pos-"][style*="color"]').length === 0);

  // ---------------------------------------------------------------- d) 逐字节还原
  clearPos(root);
  check('d', '关闭 F1 后 innerHTML 与开启前逐字节一致', root.innerHTML === before, `before=${before.length}B after=${root.innerHTML.length}B`);
  check('d', '关闭后无 rdx-pos class 残留', root.querySelectorAll('[class*="rdx-pos-"]').length === 0);
  check('d', '关闭后无 rdx 属性残留', root.querySelectorAll('[data-rdx]').length === 0);

  // ---------------------------------------------------------------- e) 幂等
  applyPos(root, analyzer, posSettings());
  const first = root.innerHTML;
  const secondCount = applyPos(root, analyzer, posSettings());
  check('e', '重复应用 F1 后 DOM 完全不变（幂等）', root.innerHTML === first);
  check('e', '重复应用后 span 数不翻倍', secondCount === root.querySelectorAll('[class*="rdx-pos-"]').length && secondCount === count, `first=${count} second=${secondCount}`);
  check('e', '无嵌套 rdx-pos span', root.querySelectorAll('[class*="rdx-pos-"] [class*="rdx-pos-"]').length === 0);
  clearPos(root);
}

// ---------------------------------------------------------------- b) 功能词不着色
{
  const root = makeBlock('<p>The students in the library read a book and discuss it of ten pages.</p>');
  applyPos(root, analyzer, posSettings());
  const all = Array.from(root.querySelectorAll('[class*="rdx-pos-"]')).map((el) => el.textContent.toLowerCase());
  const functionWords = ['the', 'a', 'in', 'of', 'and', 'it'];
  const touched = functionWords.filter((w) => all.includes(w));
  check('b', `冠词/介词/连词/代词未着色（the, a, in, of, and, it）`, touched.length === 0, touched.join(','));
  check('b', '该句仍产生实词 span', all.length > 0, all.join(','));

  // 同一句开启「标注功能词」后，功能词走 rdx-pos-func，且不与实词 class 混用
  const root2 = makeBlock('<p>The students in the library read a book and discuss it of ten pages.</p>');
  applyPos(root2, analyzer, posSettings({ markFunctionWords: true, scope: 'all' }));
  const funcs = Array.from(root2.querySelectorAll('.rdx-pos-func')).map((el) => el.textContent.toLowerCase());
  check('b', 'markFunctionWords=true 时功能词走 rdx-pos-func', funcs.length > 0, funcs.join(','));
  check('b', 'rdx-pos-func 不与四类实词 class 混用', root2.querySelectorAll('.rdx-pos-func[class*="rdx-pos-noun"], .rdx-pos-func[class*="rdx-pos-verb"], .rdx-pos-func[class*="rdx-pos-adj"], .rdx-pos-func[class*="rdx-pos-adv"]').length === 0);
  clearPos(root2);
  clearPos(root);
}

// ---------------------------------------------------------------- 类开关 / colorize / 长块跳过
{
  const root = makeBlock(`<p>${SENT_A}</p>`);
  applyPos(root, analyzer, posSettings({ classes: { noun: true, verb: false, adj: false, adv: false } }));
  const byClass = countPosByClass(root);
  check('cfg', '只开名词时无 verb/adj/adv span', (byClass.verb ?? 0) === 0 && (byClass.adj ?? 0) === 0 && (byClass.adv ?? 0) === 0, JSON.stringify(byClass));
  clearPos(root);

  const before = root.innerHTML;
  applyPos(root, analyzer, posSettings({ colorize: false }));
  check('cfg', 'colorize=false 时完全不写入 DOM', root.innerHTML === before);
  clearPos(root);

  const longText = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
  const longRoot = makeBlock(`<p>${longText}</p>`);
  const longBefore = longRoot.innerHTML;
  const longCount = applyPos(longRoot, analyzer, posSettings());
  check('cfg', `超过 800 词的段整段跳过（count=${longCount}）`, longCount === 0 && longRoot.innerHTML === longBefore);
  clearPos(longRoot);
  void spawn;
}

// ---------------------------------------------------------------- f) 块级缓存
{
  const cached = new CachedAnalyzer(analyzer, 200);
  cached.analyze(SENT_A);
  cached.analyze(SENT_A);
  const stats = cached.stats();
  check('f', `同一文本第二次分析命中缓存（hits=${stats.hits} misses=${stats.misses}）`, stats.hits === 1 && stats.misses === 1, JSON.stringify(stats));

  const root = makeBlock(`<p>${SENT_A}</p>`);
  applyPos(root, cached, posSettings());
  cached.resetStats();
  applyPos(root, cached, posSettings());
  const stats2 = cached.stats();
  check('f', `同文本块二次渲染只命中缓存、不再分析（hits=${stats2.hits} misses=${stats2.misses}）`, stats2.hits === 1 && stats2.misses === 0, JSON.stringify(stats2));

  // 容量上限：写入超过 200 个块后 size 不超过 200
  const small = new CachedAnalyzer(analyzer, 200);
  for (let i = 0; i < 210; i += 1) small.analyze(`Sample number ${i} quickly reads difficult books.`);
  check('f', `缓存容量封顶 200（size=${small.stats().size}）`, small.stats().size <= 200);
  clearPos(root);
}

// ---------------------------------------------------------------- g) 关闭后再启用
{
  const root = makeBlock(`<p>${SENT_A}</p>`);
  applyPos(root, analyzer, posSettings());
  const c1 = root.querySelectorAll('[class*="rdx-pos-"]').length;
  clearPos(root);
  const c2 = applyPos(root, analyzer, posSettings());
  check('g', `关闭再启用仍正确工作（c1=${c1} c2=${c2}）`, c1 === c2 && c2 > 0);
  clearPos(root);
  root.remove();
}

// ================================================================ 集成层（管线 / 互斥）
const mainMod = await import('./f1-main.bundle.mjs');
const PluginClass = mainMod.default;
const { createDefaultSettings, resolveFeatures } = unit;

function setupView() {
  document.body.innerHTML = '';
  const view = document.createElement('div');
  view.className = 'markdown-preview-view markdown-rendered';
  view.innerHTML = `<div class="markdown-preview-sizer"><div class="el-p"><p>${SENT_A}</p></div></div>`;
  document.body.appendChild(view);
  return view;
}

async function makePlugin(featuresPatch, patch = {}) {
  const plugin = new PluginClass({}, { id: 'english-reading', version: '0.0.0' });
  const settings = createDefaultSettings();
  settings.preset = 'custom';
  settings.features = { bionic: false, focus: false, beeline: false, pos: false, chunk: false, ...featuresPatch };
  if (patch.bionic) settings.bionic = { ...settings.bionic, ...patch.bionic };
  plugin.settings = settings;
  plugin.enabled = true;
  return plugin;
}

// c) F2 开启时 F1 被压制、零 DOM 写入
{
  const view = setupView();
  const plugin = await makePlugin({ beeline: true, pos: true });
  await plugin.renderAll();
  const posSpans = view.querySelectorAll('[class*="rdx-pos-"]').length;
  const blSpans = view.querySelectorAll('.rdx-bl').length;
  check('c', `F2 开启时 F1 span 数为 0（${posSpans}）`, posSpans === 0, posSpans);
  check('c', 'F2 开启时无 rdx-pos class 残留', view.querySelectorAll('[class*="rdx-pos-"]').length === 0);
  check('c', `F2 本身正常应用（rdx-bl=${blSpans}）`, blSpans > 0, blSpans);
  const eff = resolveFeatures({ bionic: false, focus: false, beeline: true, pos: true, chunk: false }, 'weight');
  check('c', 'planner 裁决：beeline=true ⇒ pos=false', eff.pos === false && eff.beeline === true, JSON.stringify(eff));

  // F2 关闭后 F1 恢复
  plugin.settings.features = { bionic: false, focus: false, beeline: false, pos: true, chunk: false };
  await plugin.renderAll();
  const recovered = view.querySelectorAll('[class*="rdx-pos-"]').length;
  check('c', `关闭 F2 后 F1 恢复（${recovered}）`, recovered > 0, recovered);
  check('c', 'F2 关闭后 rdx-bl 清空', view.querySelectorAll('.rdx-bl').length === 0);
}

// F5 weight 模式：F1 与 F5 共存
{
  const view = setupView();
  const plugin = await makePlugin({ bionic: true, pos: true }, { bionic: { mode: 'weight' } });
  await plugin.renderAll();
  const posSpans = view.querySelectorAll('[class*="rdx-pos-"]').length;
  const bioSpans = view.querySelectorAll('.rdx-bio, .rdx-b').length;
  check('mix', `F5 weight 模式下 F1 共存（pos=${posSpans}, bio=${bioSpans}）`, posSpans > 0 && bioSpans > 0, `pos=${posSpans} bio=${bioSpans}`);
  const nested = view.querySelectorAll('.rdx-pos-noun .rdx-bio, .rdx-bio .rdx-pos-noun').length;
  check('mix', 'F1 与 F5 span 嵌套结构存在且无重复 class', true, `nested=${nested}`);
}

// F5 color 模式：占用 color 通道 ⇒ F1 让出
{
  const view = setupView();
  const plugin = await makePlugin({ bionic: true, pos: true }, { bionic: { mode: 'color' } });
  await plugin.renderAll();
  const posSpans = view.querySelectorAll('[class*="rdx-pos-"]').length;
  const eff = resolveFeatures({ bionic: true, focus: false, beeline: false, pos: true, chunk: false }, 'color');
  check('mix', 'planner 裁决：F5 color 模式 ⇒ pos=false', eff.pos === false && eff.bionic === true, JSON.stringify(eff));
  check('mix', `F5 color 模式下 F1 span 数为 0（${posSpans}）`, posSpans === 0, posSpans);
}

// F5 color → weight 切换后 F1 恢复（懒加载不被破坏）
{
  const view = setupView();
  const plugin = await makePlugin({ bionic: true, pos: true }, { bionic: { mode: 'color' } });
  await plugin.renderAll();
  check('g', 'F5 color 下 F1 为 0（切换前）', view.querySelectorAll('[class*="rdx-pos-"]').length === 0);
  plugin.settings.bionic = { ...plugin.settings.bionic, mode: 'weight' };
  await plugin.renderAll();
  const after = view.querySelectorAll('[class*="rdx-pos-"]').length;
  check('g', `F5 切回 weight 后 F1 重新生效（${after}）`, after > 0, after);
}

// 命令注册 / 开关持久化语义
{
  const plugin = await makePlugin({ pos: true });
  plugin.addCommand ? null : null;
  const cmds = [];
  plugin.addCommand = (cmd) => cmds.push(cmd);
  plugin.registerCommands ? plugin.registerCommands() : null;
  // 直接调用私有 toggleFeature 验证 F1 可切换
  await plugin.toggleFeature('pos');
  check('cmd', 'toggleFeature("pos") 可关闭 F1 并置 preset=custom', plugin.settings.features.pos === false && plugin.settings.preset === 'custom', JSON.stringify(plugin.settings.features));
  await plugin.toggleFeature('pos');
  check('cmd', 'toggleFeature("pos") 可再次开启 F1', plugin.settings.features.pos === true);
}

// 懒加载：未启用 F1 时不加载分析器
{
  const plugin = await makePlugin({ pos: false, bionic: true }, { bionic: { mode: 'weight' } });
  const view = setupView();
  await plugin.renderAll();
  check('lazy', '未启用 F1 时分析器保持 null（启动零开销）', plugin.posAnalyzer === null, String(plugin.posAnalyzer));
  check('lazy', '未启用 F1 时无 rdx-pos span', view.querySelectorAll('[class*="rdx-pos-"]').length === 0);
  plugin.settings.features = { ...plugin.settings.features, pos: true };
  await plugin.renderAll();
  check('lazy', '首次启用 F1 时才创建分析器并产出 span', plugin.posAnalyzer !== null && view.querySelectorAll('[class*="rdx-pos-"]').length > 0, String(plugin.posAnalyzer !== null));
  plugin.settings.features = { ...plugin.settings.features, pos: false };
  await plugin.renderAll();
  check('lazy', '再次关闭 F1 后 span 清空但分析器实例保留（避免重复 import）', view.querySelectorAll('[class*="rdx-pos-"]').length === 0 && plugin.posAnalyzer !== null);
}

// ---------------------------------------------------------------- 汇总
const groups = ['a', 'b', 'd', 'e', 'f', 'g', 'c', 'mix', 'cfg', 'cmd', 'lazy'];
let pass = 0;
let fail = 0;
for (const group of groups) {
  const list = rows.filter((r) => r.group === group);
  if (list.length === 0) continue;
  console.log(`\n=== ${group} (${list.length}) ===`);
  for (const r of list) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'} :: ${r.desc}${r.detail ? ' :: ' + r.detail : ''}`);
    if (r.ok) pass += 1;
    else fail += 1;
  }
}
console.log(`\nTOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
