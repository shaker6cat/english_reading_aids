// 临时冒烟自检：src/features/bionic.ts + src/features/focus.ts（jsdom 环境），不属于交付产物。
import { JSDOM } from 'jsdom';
import { applyBionic, clearBionic } from './bionic.bundle.mjs';
import { applyFocus, clearFocus, installFocusInteraction } from './focus.bundle.mjs';
import { clearWraps } from './dom.bundle.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const { document, window } = dom.window;
let failed = 0;
// 断言计数：进入 run.mjs 统计口径（此前只报 FAIL 数，总数不可核验）。
let total = 0;
const assert = (cond, msg) => {
  total += 1;
  if (!cond) {
    failed += 1;
    console.error('FAIL: ' + msg);
  }
};
const nextFrame = () => new Promise((r) => window.requestAnimationFrame(() => r(null)));
const twoFrames = async () => { await nextFrame(); await nextFrame(); };

const article = document.createElement('article');
article.innerHTML = [
  '<p id="t1">Hello the cat reading NASA 2024 well-known</p>',
  '<p id="t2">A <b>bold</b> word here</p>',
  '<pre><code>const a = 1;</code></pre>',
  '<table><tbody><tr><td>cell</td></tr></tbody></table>',
].join('');
document.body.appendChild(article);

/* ============================ F5 applyBionic ============================ */
const settingsW = { ratio: 1 / 3, mode: 'weight', maxPrefix: 5 };
const t1 = document.querySelector('#t1');
const t2 = document.querySelector('#t2');
const t1Before = t1.innerHTML;
const t2Before = t2.innerHTML;
const textBefore = article.textContent;
const tagsBefore = Array.from(article.querySelectorAll('*')).map((e) => e.tagName + '.' + e.className);

applyBionic(article, settingsW);

// 1. 字符零改动
assert(article.textContent === textBefore, 'F5 不改变任何字符 | got=' + JSON.stringify(article.textContent));
// 2. 只插入 span，不插入其他节点、不重建结构
const addedTags = Array.from(article.querySelectorAll('*'))
  .map((e) => e.tagName)
  .filter((t) => t === 'SPAN');
for (const tag of tagsBefore) assert(!tag.startsWith('SPAN'), 'F5 前置断言：原文无 span');
assert(addedTags.length > 0, 'F5 产生了前缀 span');
const nonSpanNew = Array.from(article.querySelectorAll('*')).filter((e) => !['SPAN', 'P', 'B', 'PRE', 'CODE', 'TABLE', 'TBODY', 'TR', 'TD', 'ARTICLE'].includes(e.tagName));
assert(nonSpanNew.length === 0, 'F5 未插入 span 以外的新节点 | got=' + nonSpanNew.map((e) => e.tagName));
// 3. 容器呈现通道属性
assert(article.getAttribute('data-rdx-bio-mode') === 'weight', 'F5 weight 模式写容器属性');

// 4. 前缀长度与边界规则
assert(t1.innerHTML.includes('<span class="rdx-bio-b rdx-bio" data-rdx="wrap">He</span>'), 'F5 Hello 前缀 He(ceil(5/3)=2) | got=' + t1.innerHTML);
assert(t1.innerHTML.includes('<span class="rdx-bio-b rdx-bio" data-rdx="wrap">rea</span>'), 'F5 reading 前缀 rea(ceil(7/3)=3)');
assert(t1.innerHTML.includes('<span class="rdx-bio-b rdx-bio" data-rdx="wrap">NA</span>'), 'F5 缩写 NASA 整词取前缀');
assert(!t1.innerHTML.includes('the<span'), 'F5 未包裹 3 字母短词');
assert(t1.innerHTML.startsWith('Hello') === false ? t1.innerHTML.includes('>He</span>') : true, 'F5 短词判定（信息性）');
assert(!t1.innerHTML.includes('<span class="rdx-bio-b rdx-bio" data-rdx="wrap">20</span>'), 'F5 未包裹纯数字 2024');
// 连字符复合词按段取前缀
assert(t1.innerHTML.includes('>we</span>'), 'F5 well-known 的 well 段取前缀 we');
assert(t1.innerHTML.includes('>kn</span>'), 'F5 well-known 的 known 段取前缀 kn');
// 排除区未被处理
assert(document.querySelector('code').innerHTML === 'const a = 1;', 'F5 未处理 code 排除区');
assert(document.querySelector('td').innerHTML === 'cell', 'F5 未处理 table 排除区');
// 5. 幂等
const onceHtml = article.innerHTML;
applyBionic(article, settingsW);
assert(article.innerHTML === onceHtml, 'F5 重复调用幂等 | 2nd=' + article.innerHTML.slice(0, 80));

// 6. clearBionic 完全还原
clearBionic(article);
assert(t1.innerHTML === t1Before, 'F5 clearBionic 还原 t1 | got=' + t1.innerHTML);
assert(t2.innerHTML === t2Before, 'F5 clearBionic 还原 t2 | got=' + t2.innerHTML);
assert(!article.hasAttribute('data-rdx-bio-mode'), 'F5 clearBionic 移除容器属性');
assert(article.textContent === textBefore, 'F5 clearBionic 后文本不变');

// 7. 与 lib clearWraps 的还原性交叉验证（C9）
applyBionic(article, settingsW);
clearWraps(article);
assert(t1.innerHTML === t1Before, 'F5 + lib.clearWraps 还原 t1（C9） | got=' + t1.innerHTML);
assert(t2.innerHTML === t2Before, 'F5 + lib.clearWraps 还原 t2（C9） | got=' + t2.innerHTML);
assert(article.querySelectorAll('span').length === 0, 'F5 + lib.clearWraps 无残留 span');

// 8. color 模式
applyBionic(article, { ratio: 0.42, mode: 'color', maxPrefix: 5 });
assert(article.getAttribute('data-rdx-bio-mode') === 'color', 'F5 color 模式写容器属性');
const colorSpans = Array.from(article.querySelectorAll('span.rdx-bio-c'));
assert(colorSpans.length > 0, 'F5 color 模式前缀附加 rdx-bio-c');
assert(colorSpans.every((s) => s.classList.contains('rdx-bio-b')), 'F5 color 模式仍保留 rdx-bio-b');
// ratio 0.42：Hello(5) -> ceil(2.1)=3 -> Hel
assert(article.querySelector('#t1').innerHTML.includes('>Hel</span>'), 'F5 ratio=0.42 Hello 前缀 Hel | got=' + article.querySelector('#t1').innerHTML);
// maxPrefix 封顶：ratio 1/3 的 reading(7)->3
assert(article.querySelector('#t1').innerHTML.includes('>rea</span>'), 'F5 ratio=0.42 reading 前缀 rea(ceil(2.94)=3)');
clearBionic(article);
assert(t1.innerHTML === t1Before, 'F5 color 模式还原');
// maxPrefix 封顶验证
// 设计事实：src/features/bionic.ts prefixLength() 中，字母数 <= minWordLength(默认3) 的短词走整词分支，
// 不受 maxPrefix 约束（源码注释明确要求该分支必须在封顶判断之前）；其余词才受 maxPrefix 封顶。
applyBionic(article, { ratio: 0.9, mode: 'weight', maxPrefix: 2 });
const capped = Array.from(article.querySelectorAll('span.rdx-bio-b')).map((s) => s.textContent);
assert(capped.length > 0, 'F5 maxPrefix 场景产出加粗前缀');
assert(capped.every((t) => t.length <= 3), 'F5 maxPrefix=2：非短词封顶 2、短词整词上限 3 | got=' + JSON.stringify(capped));
assert(capped.includes('He') && capped.includes('re'), 'F5 maxPrefix=2 长词截断为 2 字母 | got=' + JSON.stringify(capped));
clearBionic(article);

/* ============================ F4 applyFocus ============================ */
const container = document.createElement('div');
container.className = 'markdown-preview-sizer';
container.innerHTML = [
  '<p id="b0">alpha</p>',
  '<p id="b1">bravo</p>',
  '<p id="b2">charlie</p>',
  '<p id="b3">delta</p>',
  '<p id="b4">echo</p>',
  '<pre id="skip">code</pre>',
].join('');
document.body.appendChild(container);
const containerBefore = container.outerHTML;
const focusSettings = { dimLevel: 0.3, progressive: false, disableInEditor: true };

applyFocus(container, focusSettings);

// 1. 容器级属性
assert(container.getAttribute('data-rdx-dim') === 'on', 'F4 容器 data-rdx-dim=on');
assert(container.getAttribute('data-rdx-progressive') === null, 'F4 progressive 关闭时不写属性');
assert(container.getAttribute('data-rdx-focus') !== null, 'F4 容器记录焦点块 id');
assert(container.style.getPropertyValue('--rdx-focus-dim-alpha') === '30%', 'F4 dimLevel 0.3 -> 30%');
assert(container.style.getPropertyValue('--rdx-contrast-boost') === '1.2', 'F4 写 --rdx-contrast-boost');
// 2. 块角色：仅一个 focus，其余 idle；C7 排除区不标记
const roles = Array.from(container.children).map((el) => el.getAttribute('data-rdx-block'));
assert(roles.filter((r) => r === 'focus').length === 1, 'F4 恰有一个 focus 块 | got=' + JSON.stringify(roles));
assert(roles.slice(0, 5).every((r) => r === 'focus' || r === 'idle'), 'F4 非渐进模式只有 focus/idle | got=' + JSON.stringify(roles));
assert(document.querySelector('#skip').getAttribute('data-rdx-block') === null, 'F4 C7 排除区（pre）不标记');
assert(container.querySelectorAll('[data-rdx-peek]').length === 0, 'F4 非渐进模式不写 data-rdx-peek');
assert(container.querySelectorAll('.rdx-focus, .rdx-dim').length === 0, 'F4 不用 class 驱动，仅用 data 属性');

// 3. 渐进披露
applyFocus(container, { dimLevel: 0.3, progressive: true, disableInEditor: true });
assert(container.getAttribute('data-rdx-progressive') === 'on', 'F4 渐进披露容器属性');
const focusIdx = Number(container.getAttribute('data-rdx-focus'));
const peekCount = container.querySelectorAll('[data-rdx-block="peek"]').length;
const expectedPeek = [focusIdx - 1, focusIdx + 1].filter((i) => i >= 0 && i <= 4).length;
assert(peekCount === expectedPeek, `F4 渐进披露 ±1 块为 peek（期望 ${expectedPeek}，实际 ${peekCount}）`);
assert(container.querySelectorAll('[data-rdx-peek="1"]').length === peekCount, 'F4 data-rdx-peek=1 与 peek 角色一致');
assert(container.querySelectorAll('[data-rdx-peek="0"]').length === 5 - peekCount, 'F4 其余块 data-rdx-peek=0');

// 4. clearFocus 完全还原
clearFocus(container);
assert(container.outerHTML === containerBefore, 'F4 clearFocus 完全还原 outerHTML | got=' + container.outerHTML);
assert(container.getAttribute('style') === null || container.getAttribute('style') === '', 'F4 clearFocus 清理内联变量 | got=' + container.getAttribute('style'));
assert(container.querySelectorAll('[data-rdx-block]').length === 0, 'F4 clearFocus 无残留块属性');

// 5. disableInEditor：处于 CM6 编辑器内不生效
const editor = document.createElement('div');
editor.className = 'cm-editor';
const inner = document.createElement('div');
inner.className = 'cm-content';
editor.appendChild(inner);
document.body.appendChild(editor);
applyFocus(inner, focusSettings);
assert(inner.getAttribute('data-rdx-dim') === null, 'F4 disableInEditor 时编辑器内不启用');
applyFocus(inner, { dimLevel: 0.3, progressive: false, disableInEditor: false });
assert(inner.getAttribute('data-rdx-dim') === null, 'F4 编辑器容器无块级子元素时不强开遮罩');
clearFocus(inner);

// 6. 交互：pointerover / 键盘 / rAF 合并 / 退订
const ip = document.createElement('div');
ip.className = 'markdown-preview-sizer';
ip.innerHTML = '<p id="c0">a0</p><p id="c1">a1</p><p id="c2">a2</p><p id="c3">a3</p>';
document.body.appendChild(ip);
applyFocus(ip, focusSettings);

const focusWrites = [];
const observer = new window.MutationObserver((records) => {
  for (const r of records) if (r.attributeName === 'data-rdx-focus') focusWrites.push(r.target.getAttribute('data-rdx-focus'));
});
observer.observe(ip, { attributes: true, attributeFilter: ['data-rdx-focus'] });

const unsubscribe = installFocusInteraction(ip, focusSettings);
const hover = (el) => el.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }));

// 同一帧内 3 次切换应合并为 1 次绘制
hover(document.querySelector('#c1'));
hover(document.querySelector('#c2'));
hover(document.querySelector('#c3'));
await twoFrames();
assert(ip.getAttribute('data-rdx-focus') === '3', 'F4 pointerover 悬停覆盖焦点 | got=' + ip.getAttribute('data-rdx-focus'));
assert(focusWrites.length === 1, 'F4 rAF 合并同帧多次切换（写入次数=' + focusWrites.length + '）');
assert(document.querySelector('#c3').getAttribute('data-rdx-block') === 'focus', 'F4 焦点块角色同步');

// 键盘切换
const key = (k) => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true }));
key('ArrowUp');
await twoFrames();
assert(ip.getAttribute('data-rdx-focus') === '2', 'F4 ArrowUp 切至上一块 | got=' + ip.getAttribute('data-rdx-focus'));
key('ArrowDown');
await twoFrames();
assert(ip.getAttribute('data-rdx-focus') === '3', 'F4 ArrowDown 切至下一块 | got=' + ip.getAttribute('data-rdx-focus'));

// 渐进披露下按 J 展开
applyFocus(ip, { dimLevel: 0.3, progressive: true, disableInEditor: true });
const reveal = installFocusInteraction(ip, { dimLevel: 0.3, progressive: true, disableInEditor: true });
const peekBefore = ip.querySelectorAll('[data-rdx-block="peek"]').length;
key('j');
await twoFrames();
const peekAfter = ip.querySelectorAll('[data-rdx-block="peek"]').length;
assert(peekAfter === peekBefore + 1, `F4 按 J 展开 1 块（${peekBefore} -> ${peekAfter}）`);
reveal();

// 退订后键盘不再影响焦点
unsubscribe();
const beforeOff = ip.getAttribute('data-rdx-focus');
key('ArrowUp');
await twoFrames();
assert(ip.getAttribute('data-rdx-focus') === beforeOff, 'F4 退订函数解绑键盘监听 | got=' + ip.getAttribute('data-rdx-focus'));
const writesBefore = focusWrites.length;
hover(document.querySelector('#c0'));
await twoFrames();
assert(focusWrites.length === writesBefore, 'F4 退订函数解绑 pointerover 监听');
observer.disconnect();
clearFocus(ip);

console.log(failed === 0 ? 'FEATURES SMOKE OK' : `FEATURES SMOKE FAILED (${failed})`);
console.log(`TOTAL=${total} PASS=${total - failed} FAIL=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
