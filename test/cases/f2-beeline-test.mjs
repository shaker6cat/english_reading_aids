// F2 Beeline 验收脚本：Node + jsdom，覆盖 a)~f) 六项断言。
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.Node = window.Node;
globalThis.Text = window.Text;
globalThis.Element = window.Element;
globalThis.HTMLElement = window.HTMLElement;
globalThis.NodeFilter = window.NodeFilter;

const beeline = await import('./beeline.bundle.mjs');
const planner = await import('./planner.bundle.mjs');
const bionic = await import('./bionic.bundle.mjs');
const chunk = await import('./chunk.bundle.mjs');

const rows = [];
let pass = 0;
let fail = 0;
function check(group, desc, ok, detail) {
  const hit = !!ok;
  if (hit) pass += 1;
  else fail += 1;
  rows.push(`${hit ? 'PASS' : 'FAIL'} [${group}] ${desc}${detail ? ' | ' + detail : ''}`);
}

const SETTINGS = {
  hueStart: 20,
  hueEnd: 210,
  saturation: 70,
  lightness: 50,
  resetPerSentence: false,
  colorA: '#1a1a1a',
  colorB: '#8fa6c4',
};
const BIONIC = { mode: 'weight', ratio: 0.4, maxPrefix: 5, minWordLength: 3, colorA: '#1a1a1a', colorB: '#8fa6c4' };
const CHUNK = { minWordsPerChunk: 2, maxWordsPerChunk: 6 };

function makeRoot(html) {
  const root = document.createElement('div');
  root.className = 'markdown-preview-view markdown-rendered';
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function words20() {
  const w = [];
  for (let i = 1; i <= 20; i += 1) w.push(`word${i}`);
  return w.join(' ') + '.';
}

function parseHue(style) {
  const m = /hsl\(\s*([-\d.]+)/.exec(style || '');
  return m ? Number(m[1]) : NaN;
}

function colorsOf(root) {
  return Array.from(root.querySelectorAll('.rdx-bl')).map((el) => el.getAttribute('style'));
}

// ---------------- 纯函数层 ----------------
check('pure', 'interpolateHue 两端点精确', beeline.interpolateHue(20, 210, 0) === 20 && beeline.interpolateHue(20, 210, 1) === 210);
check('pure', 'interpolateHue 中点=115', beeline.interpolateHue(20, 210, 0.5) === 115, `got ${beeline.interpolateHue(20, 210, 0.5)}`);
check('pure', 'interpolateHue t 越界夹到 [0,1]', beeline.interpolateHue(20, 210, -3) === 20 && beeline.interpolateHue(20, 210, 9) === 210);
check('pure', 'beelineColor 格式 hsl(h, s%, l%)', beeline.beelineColor(120, 70, 50) === 'hsl(120, 70%, 50%)', beeline.beelineColor(120, 70, 50));
check('pure', 'beelineColor 饱和度夹到 100', beeline.beelineColor(120, 500, 50) === 'hsl(120, 100%, 50%)', beeline.beelineColor(120, 500, 50));
const prog = beeline.planBeelineProgress([0, 0, 0, 0, 0], false);
check('pure', '整块推进首词进度 0', prog[0] === 0 && prog[4] === 1, JSON.stringify(prog));
const progReset = beeline.planBeelineProgress([0, 0, 1, 1], true);
check('pure', '每句复位：第 2 句首词重新从 0', progReset[2] === 0 && progReset[3] === 1, JSON.stringify(progReset));
check('pure', '空输入返回空进度', beeline.planBeelineProgress([], false).length === 0);

// ---------------- a) 单块 20 词着色与色相单调 ----------------
const rootA = makeRoot(`<p>${words20()}</p>`);
const beforeA = rootA.innerHTML;
const paintedA = beeline.applyBeeline(rootA, SETTINGS);
const spansA = Array.from(rootA.querySelectorAll('.rdx-bl'));
check('a', '20 词块着色词数=20', paintedA === 20, `painted=${paintedA}`);
check('a', 'span 数量=20', spansA.length === 20, `spans=${spansA.length}`);
check('a', '每个 span 均设置 color', spansA.every((el) => /color\s*:/.test(el.getAttribute('style') || '')));
const huesA = spansA.map((el) => parseHue(el.getAttribute('style')));
let mono = true;
for (let i = 1; i < huesA.length; i += 1) if (!(huesA[i] > huesA[i - 1])) mono = false;
check('a', '色相沿阅读顺序严格单调递增', mono, huesA.join(','));
check('a', '首词色相=hueStart 尾词=hueEnd', Math.round(huesA[0]) === 20 && Math.round(huesA[huesA.length - 1]) === 210, `${huesA[0]}..${huesA[huesA.length - 1]}`);
check('a', '不改变任何文本字符', rootA.textContent === ` ${words20()}`.trim().replace(/^/, '') || rootA.textContent.trim() === words20().trim(), JSON.stringify(rootA.textContent.trim().slice(0, 40)));

// ---------------- b) 互斥：F2 开启压制 F5 / F3 / F1，F4 共存 ----------------
const broad = { bionic: true, focus: true, beeline: true, pos: true, chunk: true };
const eff = planner.resolveFeatures(broad);
check('b', '裁决：beeline=true 时 bionic=false', eff.beeline === true && eff.bionic === false, JSON.stringify(eff));
// 改造后 beeline-exclusive 不再锁定 F3（chunk 已从锁表摘除），仅锁定 pos
check('b', '裁决：beeline=true 时 pos=false 且 chunk 不被压制（F3 正交）', eff.pos === false && eff.chunk === true, JSON.stringify(eff));
check('b', '裁决：F4 focus 不受影响=true', eff.focus === true);
check('b', '裁决：colorChannelOwner=beeline', planner.colorChannelOwner(broad) === 'beeline');
const noBee = planner.resolveFeatures({ bionic: true, focus: true, beeline: false, pos: false, chunk: true });
check('b', '裁决：F2 关闭时不改变其余开关', noBee.bionic === true && noBee.chunk === true && noBee.beeline === false);

const rootB = makeRoot('<p>The quick brown fox jumps over the lazy dog while reading.</p>');
const beforeB = rootB.innerHTML;
if (eff.beeline) beeline.applyBeeline(rootB, SETTINGS);
if (eff.bionic) bionic.applyBionic(rootB, BIONIC);
else bionic.clearBionic(rootB);
if (eff.chunk) chunk.applyChunk(rootB, CHUNK);
else chunk.clearChunk(rootB);
check('b', 'F5 前缀 span 数为 0', rootB.querySelectorAll('.rdx-bio-b').length === 0, `${rootB.querySelectorAll('.rdx-bio-b').length}`);
check('b', 'F5 任意 span 数为 0', rootB.querySelectorAll('.rdx-bio-b, .rdx-bio-s').length === 0);
check(
  'b',
  'F3 已写入块级阶梯行且无旧版 br.rdx-br',
  rootB.querySelectorAll('.rdx-vstf-line').length > 0 && rootB.querySelectorAll('br.rdx-br').length === 0,
  `lines=${rootB.querySelectorAll('.rdx-vstf-line').length}`
);
check('b', 'F1 无词性 class', rootB.querySelectorAll('[class*="rdx-pos"]').length === 0);
check('b', 'F2 span 已写入', rootB.querySelectorAll('.rdx-bl').length > 0, `${rootB.querySelectorAll('.rdx-bl').length}`);
rootB.setAttribute('data-rdx-dim', 'on');
check('b', 'F4 遮罩属性仍正常写入', rootB.getAttribute('data-rdx-dim') === 'on');
check('b', 'F4 属性写入不影响 F2 颜色', rootB.querySelectorAll('.rdx-bl[style*="color"]').length === rootB.querySelectorAll('.rdx-bl').length);

// ---------------- c) 关闭后逐字节还原 ----------------
beeline.clearBeeline(rootB);
chunk.clearChunk(rootB); // 改造后 F3 与 F2 可叠加，收尾需按 teardown 顺序一并清理
check('c', 'clearBeeline + clearChunk 后 innerHTML 与开启前逐字节一致', rootB.innerHTML === beforeB, `${JSON.stringify(rootB.innerHTML)} vs ${JSON.stringify(beforeB)}`);
check('c', '无 style 残留', rootB.querySelectorAll('[style]').length === 0);
check('c', '无 rdx 相关 span 残留', rootB.querySelectorAll('.rdx-bl').length === 0);
const leftovers = Array.from(rootB.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => a.name.startsWith('data-rdx')));
check('c', '无 data-rdx 残留（F2 层面）', leftovers.filter((el) => el.tagName !== 'DIV').length === 0);

// ---------------- d) 幂等 ----------------
const rootD = makeRoot('<p>Idempotent check for the beeline pass.</p>');
beeline.applyBeeline(rootD, SETTINGS);
const once = rootD.innerHTML;
beeline.applyBeeline(rootD, SETTINGS);
const twice = rootD.innerHTML;
beeline.applyBeeline(rootD, SETTINGS);
check('d', '重复应用 innerHTML 完全一致', once === twice && twice === rootD.innerHTML);
check('d', '重复应用词 span 数不增长', rootD.querySelectorAll('.rdx-bl').length === 6, `${rootD.querySelectorAll('.rdx-bl').length}`);

// ---------------- e) 多块独立且可复现 ----------------
const html = '<p>First block has five words here.</p><p>Second block starts again from warm hue now.</p>';
const rootE1 = makeRoot(html);
beeline.applyBeeline(rootE1, SETTINGS);
const seq1 = colorsOf(rootE1);
beeline.clearBeeline(rootE1);
rootE1.innerHTML = html;
beeline.applyBeeline(rootE1, SETTINGS);
const seq2 = colorsOf(rootE1);
check('e', '同一输入二次渲染 color 序列完全相同', JSON.stringify(seq1) === JSON.stringify(seq2), `${seq1.length} 词`);
const p1 = Array.from(rootE1.querySelectorAll('p'))[0];
const p2 = Array.from(rootE1.querySelectorAll('p'))[1];
const p1h = Array.from(p1.querySelectorAll('.rdx-bl')).map((el) => parseHue(el.getAttribute('style')));
const p2h = Array.from(p2.querySelectorAll('.rdx-bl')).map((el) => parseHue(el.getAttribute('style')));
check('e', '块 1 首词=起点色相', Math.round(p1h[0]) === 20, `${p1h[0]}`);
check('e', '块 2 首词=起点色相（无跨块累积）', Math.round(p2h[0]) === 20, `${p2h[0]}`);
check('e', '块 1 尾词=终点色相', Math.round(p1h[p1h.length - 1]) === 210, `${p1h[p1h.length - 1]}`);
check('e', '块 2 尾词=终点色相', Math.round(p2h[p2h.length - 1]) === 210, `${p2h[p2h.length - 1]}`);

// ---------------- f) 主题切换不影响颜色 ----------------
const rootF = makeRoot('<p>Theme switch must not change any color value.</p>');
beeline.applyBeeline(rootF, SETTINGS);
const beforeTheme = colorsOf(rootF);
document.body.className = 'theme-light';
const afterLight = colorsOf(rootF);
document.body.className = 'theme-dark';
const afterDark = colorsOf(rootF);
document.body.className = '';
check('f', '主题 light 后颜色不变', JSON.stringify(beforeTheme) === JSON.stringify(afterLight));
check('f', '主题 dark 后颜色不变', JSON.stringify(beforeTheme) === JSON.stringify(afterDark));
const inlineOnly = Array.from(rootF.querySelectorAll('.rdx-bl')).every((el) => {
  const s = el.getAttribute('style') || '';
  return /(^|;)\s*color\s*:/.test(s) && s.replace(/color\s*:[^;]+;?/g, '').trim() === '';
});
check('f', '颜色仅通过 inline style 写入', inlineOnly);

// ---------------- 额外：F2 与 F5 先后顺序无脏 DOM ----------------
const rootG = makeRoot('<p>Order check paragraph with several words inside.</p>');
const rawG = rootG.innerHTML;
beeline.applyBeeline(rootG, SETTINGS);
bionic.clearBionic(rootG);
check('order', 'F2 在前 + F5 clear 不破坏 F2', rootG.querySelectorAll('.rdx-bl').length > 0);
beeline.clearBeeline(rootG);
check('order', '顺序收尾后逐字节还原', rootG.innerHTML === rawG);

console.log(rows.join('\n'));
console.log(`TOTAL=${pass + fail} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
