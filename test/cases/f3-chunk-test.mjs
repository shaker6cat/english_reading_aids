/**
 * F3 意群阶梯缩进（块级 VSTF）单元测试 —— 改造版
 *
 * 改造后 F3 不再插入行内 <br class="rdx-br">，而是在原 <p> 内部生成
 * <span class="rdx-vstf-line" data-rdx-vstf-level="N" style="display:block; padding-left: N*16px">
 * 承担硬断行与阶梯缩进。因此原先针对 "p br" 的断言全部改写为针对 .rdx-vstf-line，
 * 断言数量保持 26 条（只改写，不删除）。
 */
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

const { applyChunk, clearChunk } = await import('./chunk.bundle.mjs');
const { applyBionic } = await import('./bionic.bundle.mjs');
const { planVstfLines, VSTF_LINE_CLASS, VSTF_LEVEL_ATTR, VSTF_STEP_PX, VSTF_MAX_LEVEL } = await import(
  './vstf.bundle.mjs'
);

const CH = { maxWordsPerChunk: 6, minWordsPerChunk: 2 };
const BIO = { ratio: 0.5, maxPrefix: 5, minWordLength: 3, mode: 'weight' };

const rows = [];
function check(group, desc, pass, detail) {
  rows.push({ group, desc, pass, detail });
}
function makeRoot(html) {
  const root = document.createElement('div');
  root.className = 'markdown-preview-view markdown-rendered';
  root.innerHTML = html;
  return root;
}
function blockOf(root) {
  return root.querySelector('p') ?? root;
}
/** 阶梯行元素列表（<p> 的直接子级 .rdx-vstf-line） */
function lineEls(root) {
  const block = blockOf(root);
  return Array.from(block.children).filter(
    (el) => el.classList && el.classList.contains(VSTF_LINE_CLASS)
  );
}
/** 按阶梯行切出的文本段；未切分时返回整块文本 */
function segments(root) {
  const block = blockOf(root);
  const lines = lineEls(root);
  if (lines.length === 0) return [block.textContent];
  return lines.map((l) => l.textContent);
}
function levels(root) {
  return lineEls(root).map((el) => Number(el.getAttribute(VSTF_LEVEL_ATTR)));
}
function words(s) {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/* ---------------- a. 8 词句子，max=6：吸附介词边界后断为 2 行 ----------------
 * 口径修正（两阶段语法吸附）：原文本 'She reads many English books every single evening'
 * 句内无任何语法候选点，按 SPEC 规则 c 必须整句一行（宁可不断），无法再覆盖「断成 2 行」。
 * 改用含介词候选的 8 词句（词数与 max 均不变）；无候选句行为由 temp/f3-snap-test.mjs 覆盖。
 */
const S8 = 'She reads many English books in the library';
const rootA = makeRoot('<p>' + S8 + '</p>');
const planA = planVstfLines(S8, CH);
applyChunk(rootA, CH);
const segA = segments(rootA);
check('a', '8 词句子被切成 2 段', segA.length === 2, JSON.stringify(segA));
check(
  'a',
  '每段词数≤max(6)',
  segA.every((s) => words(s) <= 6),
  segA.map(words).join('/')
);
check('a', '片段拼接与原文完全一致（去阶梯行后逐字符相等）', segA.join('') === S8, JSON.stringify(segA.join('')));
check('a', '页面 textContent 与原文一致', rootA.textContent === S8, JSON.stringify(rootA.textContent));
check(
  'a',
  '阶梯行数量 = 2（首行 + 1 个断点行）且无任何 <br> 残留',
  lineEls(rootA).length === 2 && rootA.querySelectorAll('br').length === 0,
  `lines=${lineEls(rootA).length} br=${rootA.querySelectorAll('br').length}`
);
check('a', 'plan.lines 长度 = 2（首行 + 1 个断点）', planA.lines.length === 2, planA.lines.length);

/* ---------------- b. well-known / e.g. / Dr. / 1,000 不被切断 ---------------- */
const SB =
  'This is a well-known fact and it covers e.g. the case of Dr. Smith in 1,000 labs today';
const rootB = makeRoot('<p>' + SB + '</p>');
applyChunk(rootB, CH);
const segB = segments(rootB);
check('b', '含复合词/缩写的句子未丢失字符', segB.join('') === SB, JSON.stringify(segB.join('')));
const tailChars = segB.slice(0, -1).map((s) => {
  let i = s.length - 1;
  while (i >= 0 && /\s/.test(s[i])) i -= 1;
  return i >= 0 ? s[i] : '';
});
check('b', '断点前一非空白字符不是 . , - /（缩写与复合词未被切断）', tailChars.every((c) => !/[.,/-]/.test(c)), tailChars.join('|'));
check('b', 'well-known 未被切成两半（整词落在同一行）', segB.some((s) => s.includes('well-known')), JSON.stringify(segB));
check('b', 'e.g. / Dr. 未被切开', segB.some((s) => s.includes('e.g.')) && segB.some((s) => s.includes('Dr.')), JSON.stringify(segB));
check('b', '1,000 千分位未被切开', segB.some((s) => s.includes('1,000')), JSON.stringify(segB));

/* ---------------- c. F5 + F3 共存 ---------------- */
const SC = 'The quick brown fox jumps over the lazy dog while the children watch from nearby windows';
const rootC = makeRoot('<p>' + SC + '</p>');
applyBionic(rootC, BIO);
const preBefore = rootC.querySelectorAll('span.rdx-bio-b').length;
const textBefore = rootC.textContent;
applyChunk(rootC, CH);
const preAfter = rootC.querySelectorAll('span.rdx-bio-b').length;
const linesC = lineEls(rootC).length;
check('c', 'F5 前缀 span 在 F3 之后仍然完整存在', preAfter === preBefore && preAfter > 0, preBefore + '->' + preAfter);
check('c', 'F3 阶梯行已插入（.rdx-vstf-line > 0）', linesC > 0, linesC);
check(
  'c',
  'F5 + F3 后字符流未变（.rdx-bio-b / .rdx-bio-r 未被 SPLIT 错位）',
  rootC.textContent === SC && rootC.textContent === textBefore,
  JSON.stringify(rootC.textContent)
);

/* ---------------- d. 关闭 F3 后 DOM 逐字节还原 ---------------- */
const rootD = makeRoot('<p>' + SB + '</p>');
const beforeD = rootD.innerHTML;
applyChunk(rootD, CH);
const appliedD = rootD.innerHTML;
clearChunk(rootD);
check('d', 'F3 开启确实改变了 innerHTML', appliedD !== beforeD, 'changed');
check('d', '关闭 F3 后 innerHTML 与开启前逐字节一致', rootD.innerHTML === beforeD, JSON.stringify(rootD.innerHTML));
check(
  'd',
  '关闭 F3 后无 .rdx-vstf-line 残留、无 br 残留',
  rootD.querySelectorAll('.' + VSTF_LINE_CLASS).length === 0 && rootD.querySelectorAll('br').length === 0,
  `lines=${rootD.querySelectorAll('.' + VSTF_LINE_CLASS).length} br=${rootD.querySelectorAll('br').length}`
);
check('d', '关闭 F3 后无 data-rdx 残留', rootD.querySelectorAll('[data-rdx]').length === 0, rootD.querySelectorAll('[data-rdx]').length);

// d2. F5 开启状态下的还原
const rootD2 = makeRoot('<p>' + SB + '</p>');
applyBionic(rootD2, BIO);
const beforeD2 = rootD2.innerHTML;
applyChunk(rootD2, CH);
clearChunk(rootD2);
check('d', 'F5 开启时关闭 F3 后 innerHTML 与 F5 基线逐字节一致', rootD2.innerHTML === beforeD2, JSON.stringify(rootD2.innerHTML));

/* ---------------- e. 重复应用幂等 ---------------- */
const rootE = makeRoot('<p>' + SB + '</p>');
applyChunk(rootE, CH);
const once = rootE.innerHTML;
applyChunk(rootE, CH);
check('e', 'F3 重复应用幂等（innerHTML 一致）', rootE.innerHTML === once, 'twice');
applyChunk(rootE, CH);
check('e', 'F3 三次应用仍幂等', rootE.innerHTML === once, 'third');

/* ---------------- f. 排除区与多句段落 ---------------- */
const rootF = makeRoot(
  '<p>' + S8 + '</p><pre><code>' + S8 + '</code></pre><table><tr><td>' + S8 + '</td></tr></table>'
);
applyChunk(rootF, CH);
check(
  'f',
  'pre/code 内不生成阶梯行',
  rootF.querySelectorAll('pre .' + VSTF_LINE_CLASS).length === 0,
  rootF.querySelectorAll('pre .' + VSTF_LINE_CLASS).length
);
check(
  'f',
  'table 内不生成阶梯行',
  rootF.querySelectorAll('table .' + VSTF_LINE_CLASS).length === 0,
  rootF.querySelectorAll('table .' + VSTF_LINE_CLASS).length
);
check('f', '正文段落仍然断行 | p .rdx-vstf-line', rootF.querySelector('p .' + VSTF_LINE_CLASS) !== null, 'p .rdx-vstf-line');

const multi = 'The committee reviewed every proposal. She then signed the final document and left.';
const rootG = makeRoot('<p>' + multi + '</p>');
applyChunk(rootG, CH);
const segG = segments(rootG);
check('f', '多句段落句子间也断行且保留句末标点', segG.length >= 2 && segG.join('') === multi, JSON.stringify(segG));

/* ---------------- g. 配置越界 + 阶梯层级不变量 ---------------- */
const rootH = makeRoot('<p>' + S8 + '</p>');
applyChunk(rootH, { maxWordsPerChunk: 2, minWordsPerChunk: 5 });
const overRangeOk = rootH.textContent === S8; // min > max 时自我修复、不抛错且字符流不变

const levelsA = levels(rootA);
const paddingOk = lineEls(rootA).every((el) => {
  const lv = Number(el.getAttribute(VSTF_LEVEL_ATTR));
  const style = el.getAttribute('style') || '';
  return (
    style.includes(`padding-left: ${lv * VSTF_STEP_PX}px`) &&
    style.includes(`--rdx-vstf-level: ${lv}`) &&
    style.includes('display: block')
  );
});
const pTagOk =
  rootA.querySelectorAll('p').length === 1 &&
  rootA.querySelectorAll('div').length === 0 &&
  lineEls(rootA).every((el) => el.tagName === 'SPAN');
check(
  'g',
  '配置越界自我修复 + 阶梯不变量：level ∈ [0,3] 且首行 0、padding-left = level×16px、阶梯行为 <p> 内 <span>（不换 div）',
  overRangeOk &&
    levelsA.length > 0 &&
    levelsA[0] === 0 &&
    levelsA.every((l) => l >= 0 && l <= VSTF_MAX_LEVEL) &&
    paddingOk &&
    pTagOk,
  `overRangeOk=${overRangeOk} levels=${JSON.stringify(levelsA)} paddingOk=${paddingOk} pTagOk=${pTagOk}`
);

/* ---------------- 输出 ---------------- */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const r of rows) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.group} | ${r.desc} | ${r.detail}`);
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
