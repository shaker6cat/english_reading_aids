/**
 * 打印与 reduced-motion 用例（覆盖审计「7 项零覆盖」中的「打印 / reduced-motion」）。
 *
 * 场景：打印时 F4 渐进披露会把整屏置为隐藏、F2 会把正文染色，若不复位则打印出白纸 / 彩字；
 *      开启「减弱动效」的用户期望零过渡。两者都只在 CSS 层生效，故必须对样式表本身做断言。
 *
 * 本用例做两类事：
 *   ① 静态：解析 styles.css，逐条验证 @media print / @media (prefers-reduced-motion) 的复位覆盖面；
 *   ② 耦合：把「运行时真正写到 DOM 上的属性」与「CSS 里选中的属性」对齐 ——
 *      任一侧改名（focus.ts 改 data-rdx-dim、CSS 没跟着改）都必须 FAIL，这是这两条规则的唯一保障。
 */
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const DEV_ROOT = decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/\/$/, '');
const CSS = fs.readFileSync(path.join(DEV_ROOT, 'styles.css'), 'utf8');

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail: String(detail) });

/** 取出某个 @media 块的内容（按花括号配对，忽略字符串里的括号足够用）。 */
function mediaBlock(src, query) {
  // 必须要求 }} 紧跟 @media <query>{，避免 '@media print' 误命中 '@media print-disabled'
  const re = new RegExp(`@media\\s+${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

/* ---------------------------- 1) reduced-motion ---------------------------- */
{
  const block = mediaBlock(CSS, '(prefers-reduced-motion: reduce)');
  check('1) 减弱动效', '存在 @media (prefers-reduced-motion: reduce) 块', block !== null);
  const b = block ? norm(block) : '';
  check('1) 减弱动效', '该块把 transition 置为 none', /transition:\s*none/.test(b), b.slice(0, 160));
  check('1) 减弱动效', '覆盖 F5 仿生片段 .rdx-bl', /\[data-rdx="on"\]\s*\.rdx-bl/.test(b), b.slice(0, 160));
  check('1) 减弱动效', '覆盖正文块 .markdown-preview-sizer > *', /\[data-rdx="on"\]\s*\.markdown-preview-sizer\s*>\s*\*/.test(b), b.slice(0, 200));
  check('1) 减弱动效', '作用域限定在插件开启态（不加全局 * 规则）', !/(^|\})\s*\*\s*\{/.test(b), b.slice(0, 120));
}

/* ---------------------------- 2) 打印复位 ---------------------------- */
{
  const block = mediaBlock(CSS, 'print');
  check('2) 打印复位', '存在 @media print 块', block !== null);
  const b = block ? norm(block) : '';

  check('2) 打印复位', 'F4 复位 color', /\[data-rdx="on"\]\[data-rdx-dim="on"\]\s*\.markdown-preview-sizer\s*>\s*\*[^{]*\{[^}]*color:\s*inherit\s*!important/.test(b), b.slice(0, 240));
  check('2) 打印复位', 'F4 复位 opacity', /opacity:\s*1\s*!important/.test(b));
  check('2) 打印复位', 'F4 复位 display', /display:\s*block\s*!important/.test(b));
  check('2) 打印复位', 'F4 复位 visibility', /visibility:\s*visible\s*!important/.test(b));
  check('2) 打印复位', '渐进披露无 data-rdx-dim 时也兜底复位', /\[data-rdx="on"\]\[data-rdx-progressive="on"\]\s*\.markdown-preview-sizer\s*>\s*\*/.test(b), b.slice(-240));
  check('2) 打印复位', 'F2 着色复位为正文色', /\[data-rdx="on"\]\s*\.rdx-bl[^{]*\{[^}]*color:\s*inherit\s*!important/.test(b), b.slice(0, 240));

  // C6：打印块只能用作用域选择器，不得出现未限定的 .markdown-* 全局覆盖
  const selectors = b.split('{').slice(0, -1);
  const unscoped = selectors.filter((sel) => {
    const last = norm(sel.split('}').pop() || '');
    return /\.markdown-/.test(last) && !/data-rdx/.test(last);
  });
  check('2) 打印复位', '打印块不含未限定的 .markdown-* 覆盖（C6）', unscoped.length === 0, unscoped.join(' | '));
  check('2) 打印复位', '打印块不隐藏任何切块行（分页安全）', !/\.rdx-vstf-line[^{]*\{[^}]*display:\s*none/.test(b), b.slice(0, 120));
}

/* ---------------------------- 3) 运行时属性与 CSS 选择器耦合 ---------------------------- */
{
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

  const EP = w.Element.prototype;
  EP.empty = function empty() {
    while (this.firstChild) this.removeChild(this.firstChild);
  };
  EP.createDiv = function createDiv(opts) {
    const el = this.ownerDocument.createElement('div');
    if (opts && opts.cls) el.className = opts.cls;
    this.appendChild(el);
    return el;
  };
  EP.createEl = function createEl(tag, opts) {
    const el = this.ownerDocument.createElement(tag);
    if (opts && opts.cls) el.className = opts.cls;
    this.appendChild(el);
    return el;
  };
  EP.setText = function setText(v) {
    this.textContent = v;
  };

  const { applyFocus, clearFocus } = await import('./focus.bundle.mjs');
  const view = document.createElement('div');
  view.className = 'markdown-preview-view';
  view.innerHTML = '<div class="markdown-preview-sizer"><p>para one.</p><p>para two.</p><p>para three.</p></div>';
  document.body.appendChild(view);
  document.body.setAttribute('data-rdx', 'on');

  applyFocus(view, { enabled: true, progressive: true, ratio: 0.5, peek: false });
  check('3) 属性耦合', '运行时 F4 写在容器上的 data-rdx-dim 被打印块选中', view.getAttribute('data-rdx-dim') === 'on' && /\[data-rdx-dim="on"\]/.test(CSS), `dim=${view.getAttribute('data-rdx-dim')}`);
  check('3) 属性耦合', '渐进披露写在容器上的 data-rdx-progressive 被打印块选中', view.getAttribute('data-rdx-progressive') === 'on' && /\[data-rdx-progressive="on"\]/.test(CSS), `prog=${view.getAttribute('data-rdx-progressive')}`);
  check('3) 属性耦合', 'CSS 选择器链同时限定 data-rdx="on" 与容器标记（避免误伤其他插件）', /\[data-rdx="on"\]\[data-rdx-dim="on"\]/.test(CSS));

  clearFocus(view);
  check('3) 属性耦合', 'clearFocus 移除 data-rdx-dim（打印复位只对有标记的页面生效）', view.getAttribute('data-rdx-dim') === null, String(view.getAttribute('data-rdx-dim')));
}

/* ---------------------------- 4) 样式表交付口径 ---------------------------- */
{
  // 样式不参与打包，靠 esbuild.config.mjs 拷贝到部署目录；这里断言「源样式确实非空且含两条无障碍规则」，
  // 避免出现「样式表被清空但用例仍 PASS」的空转。
  const cssStat = fs.statSync(path.join(DEV_ROOT, 'styles.css'));
  check('4) 交付口径', 'styles.css 存在且非空（> 4KB）', cssStat.size > 4096, `${cssStat.size}B`);
  check('4) 交付口径', '样式表同时含 print 与 reduced-motion 两条无障碍规则', CSS.includes('@media print') && CSS.includes('prefers-reduced-motion'));

  // 打包配置必须把样式随产物投递到安装目录，否则部署后打印规则丢失
  const buildCfg = fs.readFileSync(path.join(DEV_ROOT, 'esbuild.config.mjs'), 'utf8');
  check('4) 交付口径', '构建流程把 styles.css 投递到产物目录', /styles\.css/.test(buildCfg), 'esbuild.config.mjs');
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
