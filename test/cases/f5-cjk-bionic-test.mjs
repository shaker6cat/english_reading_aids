/**
 * F5 仿生阅读 —— 中文按词拆字回归用例（D2）
 *
 * 背景：改前 prefixLength 对「字母数 ≤ minWordLength」的词走整词加粗分支，
 * 而中文词多为 1–3 字，导致整段中文 100% 加粗、失去仿生节奏。
 * 修复口径：含汉字的词段跳过短词整词分支，按 k = max(1, ceil(len × ratio)) 取词首。
 *
 * 本用例同时锁定英文行为不变（短词仍整词、长词仍按比例），防止 D2 修复波及英文。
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

const { applyBionic, clearBionic } = await import('./bionic.bundle.mjs');

const CLS_B = 'span.rdx-bio-b';
const CLS_R = 'span.rdx-bio-r';

const rows = [];
function check(group, desc, pass, detail) {
  rows.push({ group, desc, pass, detail });
}
function makeRoot(text, tag = 'p') {
  const root = document.createElement('div');
  root.className = 'markdown-preview-view markdown-rendered';
  const el = document.createElement(tag);
  el.textContent = text;
  root.appendChild(el);
  return root;
}
function texts(root, sel) {
  return Array.from(root.querySelectorAll(sel)).map((el) => el.textContent);
}
function render(text, cfg, tag) {
  const root = makeRoot(text, tag);
  applyBionic(root, cfg);
  return root;
}

/** 默认口径（与 resolveConfig 兜底一致）：ratio 1/3、maxPrefix 5、minWordLength 3。 */
const CFG = { ratio: 1 / 3, maxPrefix: 5, minWordLength: 3, mode: 'weight' };

/* ---------------- a. 二字中文词：词首加粗 + 词尾细体 ---------------- */
const SA = '我们是朋友。';
const rootA = render(SA, CFG);
const preA = texts(rootA, CLS_B);
const sufA = texts(rootA, CLS_R);
check('a', '二字中文词被拆为「词首加粗 + 词尾细体」（我们/朋友）', preA.join('|') === '我|是|朋' && sufA.join('|') === '们|友', `pre=${preA.join('|')} suf=${sufA.join('|')}`);
check('a', '中文多字词的前缀宽度恰为 1 字（不再整词加粗）', preA.filter((t) => t.length > 0).every((t) => t.length === 1), JSON.stringify(preA));

/* ---------------- b. 单字词：仍整字加粗且不产生后缀 span ---------------- */
const rootB = render('因为下雨，所以我们不去了。', CFG);
const preB = texts(rootB, CLS_B);
const sufB = texts(rootB, CLS_R);
check(
  'b',
  '单字词（是/了）保持整字加粗，无后缀 span',
  preA.includes('是') &&
    !sufA.includes('是') &&
    preB.includes('了') &&
    !sufB.includes('了'),
  `preA=${preA.join('|')} sufA=${sufA.join('|')} preB=${preB.join('|')} sufB=${sufB.join('|')}`
);

/* ---------------- c. 中文段落加粗字占比显著下降 ---------------- */
const totalCjk = '因为下雨，所以我们不去了。'.replace(/[^\p{Script=Han}]/gu, '').length;
const boldCjk = preB.reduce((n, t) => n + t.replace(/[^\p{Script=Han}]/gu, '').length, 0);
const ratioCjk = totalCjk > 0 ? boldCjk / totalCjk : 1;
check('c', '中文段落加粗汉字占比 < 60%（改前为 100%）', ratioCjk < 0.6, `bold=${boldCjk}/${totalCjk}=${ratioCjk.toFixed(2)}`);

/* ---------------- d. 中英混合：中文词首字、拉丁串按比例 ---------------- */
const rootD = render('中文English混合test句子。', CFG);
const preD = texts(rootD, CLS_B);
const sufD = texts(rootD, CLS_R);
check('d', '中英混合：中文词取首字、英文词按 ratio 取前缀（English→Eng，test→te）', preD.join('|') === '中|Eng|混|te|句' && sufD.join('|') === '文|lish|合|st|子', `pre=${preD.join('|')} suf=${sufD.join('|')}`);

/* ---------------- e. 英文回归：短词整词加粗不变 ---------------- */
const SE = 'The cat sat on a mat';
const rootE = render(SE, CFG);
const preE = texts(rootE, CLS_B);
const sufE = texts(rootE, CLS_R);
check('e', '英文短词（≤minWordLength）仍整词加粗、无后缀 span', preE.join(' ').replace(/\s+/g, ' ').trim() === SE && sufE.length === 0, `pre=${JSON.stringify(preE)} suf=${JSON.stringify(sufE)}`);

/* ---------------- f. 英文回归：长词按比例 ---------------- */
const rootF = render('reading', CFG);
check('f', '英文长词按 ceil(7×1/3)=3 取前缀（read→rea + ding）', texts(rootF, CLS_B).join('') === 'rea' && texts(rootF, CLS_R).join('') === 'ding', `pre=${texts(rootF, CLS_B).join('')} suf=${texts(rootF, CLS_R).join('')}`);

/* ---------------- g. 还原性与幂等 ---------------- */
const rootG = render('中文English混合test句子。', CFG);
const before = rootG.textContent;
const boldBefore = rootG.querySelectorAll(CLS_B).length;
applyBionic(rootG, CFG);
const boldTwice = rootG.querySelectorAll(CLS_B).length;
clearBionic(rootG);
check('g', 'applyBionic 幂等（重复调用不重复包裹）', boldBefore === boldTwice && boldBefore > 0, `${boldBefore} → ${boldTwice}`);
check('g', 'clearBionic 后 textContent 逐字节还原且无残留 span', rootG.textContent === before && rootG.querySelectorAll('span').length === 0, `还原=${rootG.textContent === before} span=${rootG.querySelectorAll('span').length}`);

/* ---------------- h. 排除区不受影响 ---------------- */
const rootH = document.createElement('div');
rootH.className = 'markdown-preview-view markdown-rendered';
rootH.innerHTML = '<p>我们是朋友</p><pre><code>我们是朋友</code></pre>';
applyBionic(rootH, CFG);
const codeSpans = rootH.querySelectorAll('pre span').length;
check('h', '<pre>/<code> 排除区内零包裹', codeSpans === 0 && rootH.textContent === '我们是朋友我们是朋友', `codeSpans=${codeSpans} text=${rootH.textContent}`);

/* ---------------- i. 口径加固：CJK 封顶 k=1，与 ratio 无关 ---------------- */
const HIR = { ratio: 0.6, maxPrefix: 5, minWordLength: 1, mode: 'weight' };
const rootI = render('因为我们决定留在家里读书。', HIR);
const preI = texts(rootI, CLS_B);
const overWide = preI.filter((t) => /\p{Script=Han}/u.test(t) && t.length > 1);
check(
  'i',
  'ratio=0.6 时中文前缀仍恒为 1 字（汉字视觉密度大，严格「每词只粗首字」）',
  preI.length > 0 && overWide.length === 0,
  `pre=${preI.join('|')} 越界=${JSON.stringify(overWide)}`
);
const rootJ = render('reading', HIR);
check(
  'i',
  'ratio=0.6 时英文前缀仍按 ceil(len×ratio) 取（reading 7→readi），未被 CJK 封顶波及',
  texts(rootJ, CLS_B).join('') === 'readi' && texts(rootJ, CLS_R).join('') === 'ng',
  `pre=${texts(rootJ, CLS_B).join('')} suf=${texts(rootJ, CLS_R).join('')}`
);

/* ---------------- 输出 ---------------- */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const r of rows) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'} | ${r.group} | ${r.desc} | ${r.detail}`);
}
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
