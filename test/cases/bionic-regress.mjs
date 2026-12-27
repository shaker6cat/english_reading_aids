import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const w = dom.window;
globalThis.window = w;
globalThis.document = w.document;
globalThis.Node = w.Node;
globalThis.Text = w.Text;
globalThis.Element = w.Element;
globalThis.HTMLElement = w.HTMLElement;
globalThis.NodeFilter = w.NodeFilter;

const { applyBionic, clearBionic } = await import('./bionic-regress.bundle.mjs');

const INPUT = 'son was the boy and his sun, course\u2014whose Rasselas.';
const WEIGHT = { ratio: 0.5, maxPrefix: 5, minWordLength: 3, mode: 'weight' };
const COLOR = { ratio: 0.5, maxPrefix: 5, minWordLength: 3, mode: 'color' };

const rows = [];
function check(group, desc, pass, detail) {
  rows.push({ group, desc, pass, detail: detail === undefined ? '' : String(detail) });
}

function makeRoot(html) {
  const root = document.createElement('div');
  root.className = 'markdown-preview-view markdown-rendered';
  root.innerHTML = html;
  return root;
}

/* ---------- a. weight 模式 ---------- */
const rootA = makeRoot('<p>' + INPUT + '</p>');
applyBionic(rootA, WEIGHT);
const preA = Array.from(rootA.querySelectorAll('span.rdx-bio-b'));
const sufA = Array.from(rootA.querySelectorAll('span.rdx-bio-r'));
const preTexts = preA.map(s => s.textContent);
const sufTexts = sufA.map(s => s.textContent);

check('a', '模式属性 data-rdx-bio-mode', rootA.getAttribute('data-rdx-bio-mode') === 'weight', rootA.getAttribute('data-rdx-bio-mode'));

for (const word of ['son', 'was', 'the', 'his', 'and', 'boy', 'sun']) {
  const hit = preA.filter(s => s.textContent === word);
  const wholeOk = hit.length === 1;
  let noSuffix = true;
  if (hit.length === 1) {
    const next = hit[0].nextSibling;
    noSuffix = !(next && next.nodeType === 1 && next.classList && next.classList.contains('rdx-bio-r'));
  }
  check('a', '短词整词加粗 ' + word, wholeOk && noSuffix,
    wholeOk ? ('class="' + hit[0].className + '" 后缀=' + (noSuffix ? '无' : '有')) : '未找到整词前缀 span');
}

const cou = preTexts.find(t => t === 'cou');
check('a', 'course 前缀 cou 为 3 字母', !!cou, cou ? 'cou 长度=3 class="' + preA.find(s => s.textContent === 'cou').className + '"' : '未找到 cou');
const rass = preTexts.find(t => t === 'Rass');
check('a', 'Rasselas 前缀 Rass 为 4 字母', !!rass, rass ? 'Rass 长度=4' : '未找到 Rass');

const dashSpans = Array.from(rootA.querySelectorAll('span.rdx-bio-dash'));
check('a', 'whose 前缀带 rdx-bio-dash', dashSpans.length === 1 && dashSpans[0].textContent === 'who',
  dashSpans.map(s => s.textContent + ' => ' + s.className).join(' | ') || '无 dash span');
check('a', 'dash 不产生额外节点（破折号本身未包裹）',
  !Array.from(rootA.querySelectorAll('span')).some(s => s.textContent === '\u2014'), '检查是否存在仅含破折号的 span');
check('a', '前缀 span 全量清单', true, JSON.stringify(preTexts));
check('a', '后缀 span 全量清单', true, JSON.stringify(sufTexts));

/* ---------- b. color 模式 ---------- */
const rootB = makeRoot('<p>' + INPUT + '</p>');
applyBionic(rootB, COLOR);
const preB = Array.from(rootB.querySelectorAll('span.rdx-bio-b'));
check('b', '容器 data-rdx-bio-mode=color', rootB.getAttribute('data-rdx-bio-mode') === 'color', rootB.getAttribute('data-rdx-bio-mode'));
check('b', '所有前缀 span 含 rdx-bio-c', preB.length > 0 && preB.every(s => s.classList.contains('rdx-bio-c')),
  preB.map(s => s.className).slice(0, 4).join(' | '));
const inlineFw = Array.from(rootB.querySelectorAll('span, p')).filter(el => {
  const st = el.getAttribute('style') || '';
  return /font-weight/i.test(st);
});
check('b', '无 font-weight 内联覆盖', inlineFw.length === 0, inlineFw.length === 0 ? '无' : inlineFw.map(e => e.outerHTML).join(' | '));
const dashB = Array.from(rootB.querySelectorAll('span.rdx-bio-dash'));
check('b', 'color 模式 whose 仍带 dash 且含 rdx-bio-c',
  dashB.length === 1 && dashB[0].classList.contains('rdx-bio-c'), dashB.map(s => s.textContent + ' => ' + s.className).join(' | '));

/* ---------- c. 还原性 ---------- */
const rootC = makeRoot('<p>' + INPUT + '</p>');
const beforeC = rootC.innerHTML;
applyBionic(rootC, WEIGHT);
clearBionic(rootC);
check('c', 'clearBionic 后 innerHTML 逐字节还原', rootC.innerHTML === beforeC,
  rootC.innerHTML === beforeC ? '一致' : ('before=' + beforeC + ' after=' + rootC.innerHTML));
check('c', 'clearBionic 后无残留 span', rootC.querySelectorAll('span').length === 0, 'span 数=' + rootC.querySelectorAll('span').length);
check('c', 'clearBionic 后移除 data-rdx-bio-mode', !rootC.hasAttribute('data-rdx-bio-mode'), String(rootC.hasAttribute('data-rdx-bio-mode')));

/* ---------- d. 幂等性 ---------- */
const rootD = makeRoot('<p>' + INPUT + '</p>');
applyBionic(rootD, WEIGHT);
const once = rootD.innerHTML;
applyBionic(rootD, WEIGHT);
const twice = rootD.innerHTML;
check('d', 'applyBionic 两次 == 一次', once === twice, once === twice ? '一致' : ('once=' + once + ' twice=' + twice));

/* ---------- e. 排除区 ---------- */
const rootE = makeRoot('<pre>pre son was the boy</pre><p>outside son was</p><code>code son was</code>');
applyBionic(rootE, WEIGHT);
const preSpans = rootE.querySelectorAll('pre span').length;
const codeSpans = rootE.querySelectorAll('code span').length;
const pSpans = rootE.querySelectorAll('p span').length;
check('e', '<pre> 内零包裹', preSpans === 0, 'pre span 数=' + preSpans);
check('e', '<code> 内零包裹', codeSpans === 0, 'code span 数=' + codeSpans);
check('e', '<p> 正常包裹（对照组）', pSpans > 0, 'p span 数=' + pSpans);

/* ---------- 输出 ---------- */
let pass = 0, fail = 0;
for (const r of rows) {
  if (r.pass) pass++; else fail++;
  console.log((r.pass ? 'PASS' : 'FAIL') + ' [' + r.group + '] ' + r.desc + (r.detail ? ' :: ' + r.detail : ''));
}
console.log('---');
console.log('TOTAL=' + rows.length + ' PASS=' + pass + ' FAIL=' + fail);
