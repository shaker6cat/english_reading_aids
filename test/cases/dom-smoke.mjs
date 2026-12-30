// 临时冒烟测试：dom.ts（jsdom 环境），不属于交付产物。
import { JSDOM } from 'jsdom';
import { forEachTextNode, wrapRange, clearWraps, isExcluded } from './dom.bundle.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const { document } = dom.window;

// 断言计数：run.mjs 依据 TOTAL 做「断言数冻结」校验，缺失 TOTAL 即判该用例失败。
let total = 0;
let failed = 0;
const assert = (cond, msg) => {
  total += 1;
  if (!cond) {
    failed += 1;
    console.error('FAIL: ' + msg);
    process.exitCode = 1;
  }
};

const root = document.createElement('div');
root.innerHTML = [
  '<p id="p1">Hello <b>bold</b> world</p>',
  '<pre><code>const a = 1;</code></pre>',
  '<p id="p2">see https://example.com/a and <a href="https://x.com">https://x.com</a> text</p>',
  '<table><tbody><tr><td>cell</td></tr></tbody></table>',
  '<div class="callout"><div class="callout-title">Title</div><div class="callout-content">Body text</div></div>',
  '<div class="internal-embed">embedded</div>',
  '<div class="mjx-container">x^2</div>',
  '<div class="frontmatter">tags: a</div>',
].join('');
document.body.appendChild(root);

// forEachTextNode：排除区与 URL 跳过
const seen = [];
forEachTextNode(root, (n) => seen.push(n.data));
assert(seen.includes('Hello '), 'forEachTextNode 收录普通文本');
assert(seen.includes(' world'), 'forEachTextNode 收录 <b> 之后文本');
assert(!seen.some((t) => t.includes('const a')), 'forEachTextNode 跳过代码块');
assert(!seen.some((t) => t.includes('cell')), 'forEachTextNode 跳过表格');
assert(!seen.some((t) => t.includes('Title')), 'forEachTextNode 跳过 callout 标题');
assert(seen.some((t) => t.includes('Body text')), 'forEachTextNode 收录 callout 正文（未被排除）');
assert(!seen.some((t) => t.includes('embedded')), 'forEachTextNode 跳过 internal-embed');
assert(!seen.some((t) => t.includes('x^2')), 'forEachTextNode 跳过 mjx-container');
assert(!seen.some((t) => t.includes('tags: a')), 'forEachTextNode 跳过 frontmatter');

// isExcluded
assert(isExcluded(document.querySelector('code')), 'isExcluded code');
assert(isExcluded(document.querySelector('.callout-title')), 'isExcluded callout 标题');
assert(!isExcluded(document.querySelector('.callout-content')), 'isExcluded callout 正文为 false');
assert(isExcluded(document.querySelector('.internal-embed')), 'isExcluded internal-embed');
assert(!isExcluded(document.querySelector('#p1')), 'isExcluded 普通段落为 false');

// wrapRange + clearWraps
const p1 = document.querySelector('#p1');
const textNode = p1.firstChild;
const before = p1.innerHTML;
wrapRange(textNode, 0, 5, 'rdx-bio');
assert(p1.innerHTML === '<span class="rdx-bio" data-rdx="wrap">Hello</span> <b>bold</b> world', 'wrapRange 包裹前缀 | got=' + p1.innerHTML);
wrapRange(p1.lastChild, 1, 6, 'rdx-bio');
assert(p1.innerHTML.includes('>world</span>'), 'wrapRange 单节点内二次包裹 | got=' + p1.innerHTML);
clearWraps(p1);
assert(p1.innerHTML === before, 'clearWraps 完全还原 | got=' + p1.innerHTML);

// 越界与空区间
const p3 = document.createElement('p');
p3.textContent = 'abc';
wrapRange(p3.firstChild, 5, 9, 'rdx-bio');
assert(p3.innerHTML === 'abc', 'wrapRange 越界不产生变更');
wrapRange(p3.firstChild, 2, 2, 'rdx-bio');
assert(p3.innerHTML === 'abc', 'wrapRange 空区间不产生变更');

console.log(process.exitCode ? 'DOM SMOKE FAILED' : 'DOM SMOKE OK');
console.log(`TOTAL=${total} PASS=${total - failed} FAIL=${failed}`);
