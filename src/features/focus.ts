// F4 专注遮罩 + 渐进披露 —— Reading View 专用。
// 规格来源：技术报告 §5.4、§2 C5（不缓存 rect）/ C6（样式走 CSS 变量）/ C7（排除区）/ C9（可还原）。
//
// 属性契约（与 styles.css 第 6 节选择器严格对齐，改动前必须同步 CSS）：
//   容器：data-rdx-dim="on"          遮罩生效（关闭时移除该属性，规则整体失效）
//         data-rdx-progressive="on"  渐进披露生效
//         data-rdx-focus="<块索引>"   当前焦点块 id（C5：记录文档内序号，不记录屏幕坐标）
//   块：  data-rdx-block = "focus" | "peek" | "idle"   角色（CSS 用 :not([data-rdx-block="focus"]) 淡化）
//         data-rdx-peek  = "1" | "0"                  仅渐进披露模式写入，标记 ±1 可见块
//
// 性能条款：MUST NOT 逐块反复增删 class。本实现只在角色真正变化时写一次属性（Map 差量），
// 容器级开关全程只写 O(1) 次；同一帧内多次焦点切换由 requestAnimationFrame 合并。

import { isExcluded } from '../lib/dom';
import type { FocusSettings } from '../lib/types';


const ATTR_BLOCK = 'data-rdx-block';
const ATTR_DIM = 'data-rdx-dim';
const ATTR_PROGRESSIVE = 'data-rdx-progressive';
const ATTR_PEEK = 'data-rdx-peek';
const ATTR_FOCUS = 'data-rdx-focus';

const VAR_DIM_ALPHA = '--rdx-focus-dim-alpha';
const VAR_CONTRAST_BOOST = '--rdx-contrast-boost';

const ROLE_FOCUS = 'focus';
const ROLE_PEEK = 'peek';
const ROLE_IDLE = 'idle';

/** §5.4 作用粒度：块级元素。MUST NOT 作用于行内 span。 */
const BLOCK_TAGS = new Set([
  'P',
  'LI',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'DL',
  'DT',
  'DD',
  'DIV',
  'SECTION',
  'FIGURE',
  'HR',
]);

const DEFAULT_DIM_LEVEL = 0.3;
/** §5.4：开启遮罩后必须提升 F1/F2 的颜色饱和补偿。 */
const CONTRAST_BOOST = '1.2';

interface VarSnapshot {
  name: string;
  /** 覆盖前的 inline 值；空串表示原本没有该变量。 */
  value: string;
}

interface FocusState {
  root: HTMLElement;
  blocks: HTMLElement[];
  indexOf: Map<HTMLElement, number>;
  /** 已写入的角色缓存，用于差量更新。 */
  roles: Map<HTMLElement, string>;
  /** 已写入的 peek 标记缓存。 */
  peeks: Map<HTMLElement, string>;
  /** 当前焦点块索引，-1 表示无焦点。 */
  index: number;
  /** 指针悬停覆盖的块索引，-1 表示无覆盖。 */
  hover: number;
  /** 渐进披露的额外展开块数（按 J 累加）。 */
  reveal: number;
  progressive: boolean;
  /** 待执行的 rAF id，0 表示无排程。 */
  frame: number;
  /** 待应用的目标块索引，-1 表示无待办。 */
  pending: number;
  vars: VarSnapshot[];
  /** 应用前的 style 属性快照，null 表示原本没有该属性（还原时需整体移除空 style）。 */
  styleAttr: string | null;
  offs: Array<() => void>;
  /** D7：分段渲染替换块集合后的延迟自检计时器，null 表示未排程。 */
  settle: ReturnType<typeof setTimeout> | null;
  /** D7：sizer 顶层子节点增删观察器。 */
  observer: MutationObserver | null;
}

const registry = new WeakMap<HTMLElement, FocusState>();

function resolveSettings(settings: FocusSettings): FocusSettings {
  const s = (settings ?? ({} as FocusSettings)) as Partial<FocusSettings>;
  const raw = typeof s.dimLevel === 'number' && Number.isFinite(s.dimLevel) ? s.dimLevel : DEFAULT_DIM_LEVEL;
  return {
    dimLevel: Math.max(0, Math.min(1, raw)),
    progressive: s.progressive === true,
    disableInEditor: s.disableInEditor !== false,
  };
}

function isBlockCandidate(el: HTMLElement): boolean {
  if (!el || el.nodeType !== 1) return false;
  if (!BLOCK_TAGS.has(el.tagName)) return false;
  if (isExcluded(el)) return false;
  const text = el.textContent ?? '';
  return text.trim() !== '';
}

/**
 * 收集块级候选：只看 root 的顶层子元素。
 * 理由：Reading View 的 `p` / `li` 均作为 `.markdown-preview-sizer` 的直接子元素出现，
 * 顶层收集既能天然避免嵌套重复（li 内的 p 不会与 li 同时成为焦点块），
 * 也与 styles.css 的兄弟选择器（`.markdown-preview-sizer > *`）保持一致。
 */
function collectBlocks(root: HTMLElement): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  const children = root.children;
  for (let i = 0; i < children.length; i += 1) {
    const el = children[i] as HTMLElement;
    if (isBlockCandidate(el)) blocks.push(el);
  }
  return blocks;
}

/** 两个块序列是否为同一批元素、同一顺序。 */
function sameBlocks(a: HTMLElement[], b: HTMLElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 块是否仍挂在 root 顶层（D3：Reading View 滚动会把 sizer 的 section 从 DOM 卸载、回滚时再回挂）。 */
function isAttached(state: FocusState, el: HTMLElement): boolean {
  if (!el) return false;
  if (typeof el.isConnected === 'boolean' && !el.isConnected) return false;
  return el.parentElement === state.root;
}

/**
 * S3b / D3-A：块集合一致性校验 + 按需重建。
 * 一致（同一批元素、同一顺序、全部仍挂在 root 顶层）时返回 false，调用方只重算 paint；
 * 不一致时以 root 当前顶层候选为准全量重建 blocks / indexOf，并清掉已离场块的残留属性，
 * 返回 true 表示发生过重建（调用方应按最新集合重新定位焦点）。
 */
function resyncBlocks(state: FocusState): boolean {
  let intact = true;
  for (let i = 0; i < state.blocks.length; i += 1) {
    if (!isAttached(state, state.blocks[i])) {
      intact = false;
      break;
    }
  }

  const next = collectBlocks(state.root);
  if (intact && sameBlocks(state.blocks, next)) return false;

  const keep = new Set<HTMLElement>();
  for (let i = 0; i < next.length; i += 1) keep.add(next[i]);

  for (let i = 0; i < state.blocks.length; i += 1) {
    const el = state.blocks[i];
    if (keep.has(el)) continue;
    state.roles.delete(el);
    state.peeks.delete(el);
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute(ATTR_BLOCK);
      el.removeAttribute(ATTR_PEEK);
    }
  }

  state.blocks = next;
  state.indexOf.clear();
  for (let i = 0; i < next.length; i += 1) state.indexOf.set(next[i], i);

  // 索引随集合变化而失效：越界即复位，交给后续 resolveInitialIndex / paint 重新定位
  if (state.hover >= next.length) state.hover = -1;
  if (state.index >= next.length) state.index = -1;

  return true;
}

function isInsideEditor(root: HTMLElement): boolean {
  if (typeof root.closest !== 'function') return false;
  return root.closest('.cm-editor') !== null;
}

function setVar(state: FocusState, name: string, value: string): void {
  const style = state.root.style;
  if (!style || typeof style.setProperty !== 'function') return;
  if (!state.vars.some((v) => v.name === name)) {
    state.vars.push({ name, value: style.getPropertyValue(name) });
  }
  style.setProperty(name, value);
}

function restoreVars(state: FocusState): void {
  const style = state.root.style;
  if (style && typeof style.removeProperty === 'function') {
    for (let i = state.vars.length - 1; i >= 0; i -= 1) {
      const item = state.vars[i];
      if (item.value === '') style.removeProperty(item.name);
      else style.setProperty(item.name, item.value);
    }
    // 原本没有 style 属性时，移除变量后留下的空 style="" 也要一并清掉（C9 完整还原）
    if (state.styleAttr === null && style.length === 0 && typeof state.root.removeAttribute === 'function') {
      state.root.removeAttribute('style');
    }
  }
  state.vars = [];
}

/** 视口中心线命中的块（C5：每次即时测量，不缓存 rect）。 */
function resolveInitialIndex(state: FocusState): number {
  const blocks = state.blocks;
  if (blocks.length === 0) return -1;

  const doc = state.root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  const innerHeight =
    view && typeof view.innerHeight === 'number' && view.innerHeight > 0
      ? view.innerHeight
      : doc && doc.documentElement
        ? doc.documentElement.clientHeight
        : 0;
  const centerY = innerHeight > 0 ? innerHeight / 2 : 0;

  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < blocks.length; i += 1) {
    const el = blocks[i];
    if (typeof el.getBoundingClientRect !== 'function') continue;
    const rect = el.getBoundingClientRect();
    if (!rect) continue;
    if (rect.height === 0 && rect.width === 0) continue;
    const mid = rect.top + rect.height / 2;
    const distance = Math.abs(mid - centerY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }

  return bestIndex;
}

function requestFrame(root: HTMLElement): (cb: () => void) => number {
  const doc = root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  if (view && typeof view.requestAnimationFrame === 'function') {
    return (cb) => view.requestAnimationFrame(cb);
  }
  const g = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number };
  if (typeof g.requestAnimationFrame === 'function') {
    return (cb) => g.requestAnimationFrame!(cb);
  }
  return (cb) => setTimeout(cb, 16) as unknown as number;
}

function cancelFrame(state: FocusState): void {
  if (!state.frame) return;
  const doc = state.root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  if (view && typeof view.cancelAnimationFrame === 'function') view.cancelAnimationFrame(state.frame);
  else clearTimeout(state.frame as unknown as ReturnType<typeof setTimeout>);
  state.frame = 0;
  state.pending = -1;
}

function setRole(state: FocusState, el: HTMLElement, role: string): void {
  if (state.roles.get(el) !== role) {
    el.setAttribute(ATTR_BLOCK, role);
    state.roles.set(el, role);
  }

  const peek = state.progressive ? (role === ROLE_PEEK ? '1' : '0') : null;
  const prevPeek = state.peeks.has(el) ? state.peeks.get(el) : null;
  if (peek === null) {
    if (prevPeek !== null) {
      el.removeAttribute(ATTR_PEEK);
      state.peeks.delete(el);
    }
    return;
  }
  if (prevPeek !== peek) {
    el.setAttribute(ATTR_PEEK, peek);
    state.peeks.set(el, peek);
  }
}

/** 把焦点落到第 index 个块，并按差量刷新区块角色。 */
function paint(state: FocusState, index: number): void {
  const blocks = state.blocks;
  if (blocks.length === 0) {
    state.index = -1;
    state.root.removeAttribute(ATTR_DIM);
    state.root.removeAttribute(ATTR_FOCUS);
    return;
  }

  const next = Math.max(0, Math.min(Math.round(index), blocks.length - 1));
  state.index = next;

  state.root.setAttribute(ATTR_DIM, 'on');
  state.root.setAttribute(ATTR_FOCUS, String(next));

  for (let i = 0; i < blocks.length; i += 1) {
    let role = ROLE_IDLE;
    if (i === next) role = ROLE_FOCUS;
    else if (state.progressive && i >= next - 1 && i <= next + 1 + state.reveal) role = ROLE_PEEK;
    setRole(state, blocks[i], role);
  }
}

/**
 * D7-M1：视口内是否仍有可见角色块（focus / peek）。
 * CSS 只让 focus / peek 显形，二者全部离屏时整屏会 visibility:hidden。
 */
function hasVisibleRoleInViewport(state: FocusState): boolean {
  const blocks = state.blocks;
  if (blocks.length === 0) return true;

  const doc = state.root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  const innerHeight =
    view && typeof view.innerHeight === 'number' && view.innerHeight > 0
      ? view.innerHeight
      : doc && doc.documentElement
        ? doc.documentElement.clientHeight
        : 0;
  if (innerHeight <= 0) return true;

  for (let i = 0; i < blocks.length; i += 1) {
    const el = blocks[i];
    const role = el.getAttribute(ATTR_BLOCK);
    if (role !== ROLE_FOCUS && role !== ROLE_PEEK) continue;
    if (typeof el.getBoundingClientRect !== 'function') return true;
    const rect = el.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top < innerHeight) return true;
  }
  return false;
}

/** D7：视口内无可见角色块时重建并重绘；先清差量缓存，否则复用节点上的属性无法回流。 */
function ensureVisibleFocus(state: FocusState): void {
  if (state.blocks.length === 0) return;
  if (hasVisibleRoleInViewport(state)) return;
  // D7-M2：setRole 走差量缓存，节点被复用而属性已剥离时缓存命中会跳过 setAttribute
  state.roles.clear();
  state.peeks.clear();
  resyncBlocks(state);
  paint(state, resolveInitialIndex(state));
}

/** D7：rAF 之后仍可能发生 section 回挂，用一次延迟补绘覆盖该窗口（非轮询）。 */
const SETTLE_MS = 120;

/** D7-S1：debounce，渲染流结束后统一补一次，而不是保留首个计时器。 */
function scheduleSettle(state: FocusState): void {
  const doc = state.root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  const cancel = (handle: ReturnType<typeof setTimeout>): void => {
    if (view && typeof view.clearTimeout === 'function') view.clearTimeout(handle as unknown as number);
    else clearTimeout(handle);
  };
  if (state.settle !== null) cancel(state.settle);
  const run = (): void => {
    state.settle = null;
    ensureVisibleFocus(state);
  };
  state.settle =
    view && typeof view.setTimeout === 'function'
      ? (view.setTimeout(run, SETTLE_MS) as unknown as ReturnType<typeof setTimeout>)
      : setTimeout(run, SETTLE_MS);
}

/** 同一帧内的多次切换合并为一次绘制。 */
function schedulePaint(state: FocusState, index: number): void {
  if (index < 0) return;
  state.pending = index;
  if (state.frame) return;
  state.frame = requestFrame(state.root)(() => {
    state.frame = 0;
    const target = state.pending;
    state.pending = -1;
    if (target < 0) return;
    // 派发到出帧之间 DOM 仍可能被卸载 / 回挂：重建后按最新集合重新定位，否则沿用排队索引
    if (resyncBlocks(state)) {
      paint(state, resolveInitialIndex(state));
      scheduleSettle(state);
      return;
    }
    paint(state, target);
    scheduleSettle(state);
  });
}

function createState(root: HTMLElement, cfg: FocusSettings): FocusState {
  const blocks = collectBlocks(root);
  const indexOf = new Map<HTMLElement, number>();
  for (let i = 0; i < blocks.length; i += 1) indexOf.set(blocks[i], i);

  const state: FocusState = {
    root,
    blocks,
    indexOf,
    roles: new Map(),
    peeks: new Map(),
    index: -1,
    hover: -1,
    reveal: 0,
    progressive: cfg.progressive,
    frame: 0,
    pending: -1,
    vars: [],
    styleAttr: typeof root.getAttribute === 'function' ? root.getAttribute('style') : null,
    offs: [],
    settle: null,
    observer: null,
  };

  registry.set(root, state);

  if (blocks.length === 0) {
    root.removeAttribute(ATTR_DIM);
    root.removeAttribute(ATTR_PROGRESSIVE);
    root.removeAttribute(ATTR_FOCUS);
    return state;
  }

  setVar(state, VAR_DIM_ALPHA, `${Math.round(cfg.dimLevel * 100)}%`);
  setVar(state, VAR_CONTRAST_BOOST, CONTRAST_BOOST);
  if (cfg.progressive) root.setAttribute(ATTR_PROGRESSIVE, 'on');
  else root.removeAttribute(ATTR_PROGRESSIVE);

  paint(state, resolveInitialIndex(state));
  return state;
}

function detach(state: FocusState): void {
  const offs = state.offs;
  state.offs = [];
  for (let i = 0; i < offs.length; i += 1) {
    try {
      offs[i]();
    } catch {
      // 单个监听解绑失败不应阻断其余清理
    }
  }
  if (state.settle !== null) {
    const doc = state.root.ownerDocument;
    const view = doc ? doc.defaultView : null;
    if (view && typeof view.clearTimeout === 'function') view.clearTimeout(state.settle as unknown as number);
    else clearTimeout(state.settle);
    state.settle = null;
  }
  if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
  }
  cancelFrame(state);
}

/**
 * 应用 F4：标记块集合、按视口中心线设定初始焦点、开启遮罩（渐进披露按设置）。
 * 幂等：重复调用先清理旧状态，避免属性残留与索引错位。
 */
export function applyFocus(root: HTMLElement, settings: FocusSettings): void {
  if (!root) return;

  if (registry.has(root)) clearFocus(root);

  const cfg = resolveSettings(settings);
  if (cfg.disableInEditor && isInsideEditor(root)) return;

  createState(root, cfg);
}

/** 还原 F4：移除本模块写入的全部属性与内联变量，DOM 恢复到应用前状态。 */
export function clearFocus(root: HTMLElement): void {
  if (!root) return;

  const state = registry.get(root);
  if (state) {
    detach(state);
    for (let i = 0; i < state.blocks.length; i += 1) {
      state.blocks[i].removeAttribute(ATTR_BLOCK);
      state.blocks[i].removeAttribute(ATTR_PEEK);
    }
    state.roles.clear();
    state.peeks.clear();
    restoreVars(state);
    registry.delete(root);
  } else {
    // 无状态兜底：清理可能的残留标记
    const marked = Array.from(root.querySelectorAll(`[${ATTR_BLOCK}]`));
    for (let i = 0; i < marked.length; i += 1) {
      marked[i].removeAttribute(ATTR_BLOCK);
      marked[i].removeAttribute(ATTR_PEEK);
    }
  }

  root.removeAttribute(ATTR_DIM);
  root.removeAttribute(ATTR_PROGRESSIVE);
  root.removeAttribute(ATTR_FOCUS);
}

/**
 * 安装交互（指针悬停覆盖 + ArrowUp/ArrowDown 切换 + J 展开 + scroll 跟随）。
 * 返回退订函数，负责解绑本模块注册的全部监听器并取消未执行的 rAF 任务。
 * 注意：退订只解绑监听器，不还原 DOM；还原请另行调用 clearFocus。
 */
export function installFocusInteraction(
  root: HTMLElement,
  settings: FocusSettings
): () => void {
  if (!root) return () => {};

  if (!registry.has(root)) applyFocus(root, settings);
  const state = registry.get(root);
  if (!state) return () => {};

  // 重复安装时先卸载上一轮监听，避免监听器叠加
  detach(state);

  const offs: Array<() => void> = [];
  const add = (
    target: EventTarget,
    type: string,
    handler: EventListener,
    options?: AddEventListenerOptions
  ): void => {
    target.addEventListener(type, handler, options);
    offs.push(() => target.removeEventListener(type, handler, options));
  };

  const pickIndex = (target: EventTarget | null): number => {
    let el = target as HTMLElement | null;
    while (el && el !== root) {
      const idx = state.indexOf.get(el);
      if (typeof idx === 'number') return idx;
      const parent: HTMLElement | null = el.parentElement;
      if (!parent) break;
      el = parent;
    }
    return -1;
  };

  /** 先对齐真实 DOM 再算中心线索引：集合已失效时旧索引会指向不可见块（D3-A）。 */
  const resyncAndResolve = (): number => {
    resyncBlocks(state);
    return resolveInitialIndex(state);
  };

  const onPointerOver: EventListener = (event) => {
    resyncBlocks(state);
    const idx = pickIndex(event.target);
    if (idx < 0) return;
    state.hover = idx;
    state.reveal = 0;
    schedulePaint(state, idx);
  };

  const onPointerLeave: EventListener = () => {
    state.hover = -1;
    state.reveal = 0;
    schedulePaint(state, resyncAndResolve());
  };

  const onScroll: EventListener = () => {
    if (state.hover >= 0) return; // 悬停覆盖优先于滚动
    schedulePaint(state, resyncAndResolve());
  };

  const onKeyDown: EventListener = (event) => {
    const key = event as KeyboardEvent;
    const target = key.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName ?? '';
      if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    }
    if (state.blocks.length === 0) return;
    resyncBlocks(state);
    if (state.blocks.length === 0) return;

    const base = state.hover >= 0 ? state.hover : state.index;
    if (key.key === 'ArrowDown' || key.key === 'ArrowUp') {
      const delta = key.key === 'ArrowDown' ? 1 : -1;
      const next = Math.max(0, Math.min(state.blocks.length - 1, base + delta));
      if (next === base) return;
      state.hover = next;
      state.reveal = 0;
      schedulePaint(state, next);
      if (typeof key.preventDefault === 'function') key.preventDefault();
      return;
    }

    if (state.progressive && (key.key === 'j' || key.key === 'J')) {
      state.reveal += 1;
      schedulePaint(state, state.hover >= 0 ? state.hover : state.index);
      if (typeof key.preventDefault === 'function') key.preventDefault();
    }
  };

  add(root, 'pointerover', onPointerOver);
  add(root, 'pointerleave', onPointerLeave);

  const doc = root.ownerDocument;
  const view = doc ? doc.defaultView : null;
  const passive: AddEventListenerOptions = { passive: true };
  if (view) add(view, 'scroll', onScroll, passive);
  if (doc) add(doc, 'keydown', onKeyDown);

  // D7-S4：已脱挂容器不再挂观察器
  const ObserverCtor =
    view && typeof (view as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver === 'function'
      ? (view as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver
      : null;
  if (ObserverCtor && root.isConnected) {
    const observer = new ObserverCtor(() => {
      const fallback = state.hover >= 0 ? state.hover : state.index;
      schedulePaint(state, fallback >= 0 ? fallback : resolveInitialIndex(state));
    });
    observer.observe(root, { childList: true });
    state.observer = observer;
    offs.push(() => {
      observer.disconnect();
      if (state.observer === observer) state.observer = null;
    });
  }

  state.offs = offs;
  return () => detach(state);
}
