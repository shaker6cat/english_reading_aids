/**
 * F3 阶梯缩进层级契约回归用例（锁定 2026-12-27 真机实测结论的离线等价）
 *
 * 真机实测链路（reload 插件 → previewMode.rerender(true) → 命令 enter-focus-reading → 滚动惰性渲染）
 * 无法在 T1 离线门禁复现，故把其中可离线锁定的三件事固化为断言：
 *   1. 真实长难句的 level 分布：首行 0、逐级递增、∈[0, VSTF_MAX_LEVEL]，4 行 [0,1,2,3] 快照；
 *   2. 每个阶梯行的 inline 样式：padding-left = level × VSTF_STEP_PX、--rdx-vstf-level 与属性同值、
 *      display: block，且阶梯行是 <p> 内的 <span>（不换 div、无 <br> 残留）；
 *   3. styles.css 契约：level>0 行的引导线与 gap 规则（margin-left 负值抵消缩进）必须存在。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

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
const { planVstfLines, VSTF_LINE_CLASS, VSTF_LEVEL_ATTR, VSTF_STEP_PX, VSTF_MAX_LEVEL } = await import(
  './vstf.bundle.mjs'
);

const CH = { maxWordsPerChunk: 6, minWordsPerChunk: 2 };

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
function lineEls(root) {
  const block = root.querySelector('p') ?? root;
  return Array.from(block.children).filter((el) => el.classList && el.classList.contains(VSTF_LINE_CLASS));
}
function levelsOf(root) {
  return lineEls(root).map((el) => Number(el.getAttribute(VSTF_LEVEL_ATTR)));
}

/* 真机实测用例句：主句 + while 状语从句 + because 原因从句。 */
const SENT =
  'The cat sat over the fence while the children watched from the nearby windows because they had nothing else to do today.';

/* ---------------- a. 层级分布快照 ---------------- */
const plan = planVstfLines(SENT, CH);
const rootA = makeRoot('<p>' + SENT + '</p>');
applyChunk(rootA, CH);
const lvA = levelsOf(rootA);

// v0.2 层级契约变更（评审裁决：按类别分档，介词不入栈）：
// over(介词)=0 → while(从属连词)+1=1 → from(介词)沿用=1 → because(从属连词)+1=2 → to(介词)沿用=2
check('a', 'plan.lines 层级序列快照为 [0,1,1,2,2]（介词不入栈语义）',
  JSON.stringify(plan.lines.map((l) => l.level)) === '[0,1,1,2,2]', JSON.stringify(plan.lines.map((l) => l.level)));
check('a', '渲染后阶梯行数量 = plan.lines 数量（5 行）', lineEls(rootA).length === plan.lines.length && lvA.length === 5, `lines=${lineEls(rootA).length} plan=${plan.lines.length}`);
check('a', '首行 level=0，且各级缩进逐行递增（不跳级、不回退）', lvA[0] === 0 && lvA.every((lv, i) => i === 0 || lv >= lvA[i - 1]), JSON.stringify(lvA));
check('a', `所有 level ∈ [0, ${VSTF_MAX_LEVEL}]`, lvA.every((lv) => lv >= 0 && lv <= VSTF_MAX_LEVEL), JSON.stringify(lvA));

/* ---------------- b. inline 样式与 DOM 载体契约 ---------------- */
const styleOk = lineEls(rootA).every((el) => {
  const lv = Number(el.getAttribute(VSTF_LEVEL_ATTR));
  const style = el.getAttribute('style') || '';
  return (
    style.includes(`padding-left: ${lv * VSTF_STEP_PX}px`) &&
    style.includes(`--rdx-vstf-level: ${lv}`) &&
    style.includes('display: block')
  );
});
check('b', '每个阶梯行 padding-left = level × 16px、--rdx-vstf-level 与属性同值、display:block', styleOk, JSON.stringify(lineEls(rootA).map((el) => el.getAttribute('style'))));
check('b', '阶梯行是 <p> 内的 <span>，不出现 div 容器', rootA.querySelectorAll('p').length === 1 && rootA.querySelectorAll('div').length === 0 && lineEls(rootA).every((el) => el.tagName === 'SPAN'), `p=${rootA.querySelectorAll('p').length} div=${rootA.querySelectorAll('div').length}`);
check('b', '无旧版 <br> 载体残留', rootA.querySelectorAll('br').length === 0, `br=${rootA.querySelectorAll('br').length}`);
check('b', '阶梯切分不丢字符：textContent 与原文逐字节相等', rootA.textContent === SENT, `len=${rootA.textContent.length}/${SENT.length}`);

/* ---------------- c. styles.css 层级与 gap 契约 ---------------- */
const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const levelSelectorsOk = [1, 2, 3].every((lv) =>
  css.includes(`[data-rdx="on"] .rdx-vstf-line[data-rdx-vstf-level="${lv}"]`)
);
check('c', 'styles.css 存在 level 1/2/3 三条层级选择器', levelSelectorsOk, `ok=${levelSelectorsOk}`);
check(
  'c',
  'level>0 行有 gap 规则 margin-left: calc(-1 * var(--rdx-vstf-indent-gap, 8px))',
  /margin-left:\s*calc\(-1\s*\*\s*var\(--rdx-vstf-indent-gap,\s*8px\)\)/.test(css),
  'margin-left gap rule'
);
check('c', 'level>0 行有引导线 border-left: 2px solid var(--rdx-chunk-marker)', /border-left:\s*2px solid var\(--rdx-chunk-marker\)/.test(css), 'border-left rule');
check('c', '阶梯行基础规则 display:block 存在', /\[data-rdx="on"\]\s*\.rdx-vstf-line\s*\{[^}]*display:\s*block/.test(css), 'display:block rule');

/* ---------------- d. 关闭后结构归零 ---------------- */
const textBefore = rootA.textContent;
clearChunk(rootA);
check('d', 'clearChunk 后无阶梯行残留且文本逐字节还原', lineEls(rootA).length === 0 && rootA.textContent === textBefore, `lines=${lineEls(rootA).length} 还原=${rootA.textContent === textBefore}`);

/* ---------------- 输出 ---------------- */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const r of rows) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.group} | ${r.desc} | ${r.detail}`);
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
