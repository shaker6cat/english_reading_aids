// 插件集成层 —— 入口
// 规格来源：技术报告 §1.4（工程路径约束）、§2 C1/C5/C6/C9/C10、§4（渲染管线）、§5.4（F4）、§5.5（F5）、
//           §6.1/§6.2（组合裁决）、§6.3（预设）、§8（P1 门禁：Reading only，MUST NOT 触碰 CM6）。
// 设计要点：
//   1. Reading View 的唯一渲染入口是 registerMarkdownPostProcessor（C1），P1 不注册任何 CM6 扩展。
//   2. 管线顺序在 P1 只用到 STAGE 0 extract → STAGE 2 decorate-w（F5）→ STAGE 5 visibility（F4），
//      每个 STAGE 之后等待一次 requestAnimationFrame，保证布局稳定后再进入下一 STAGE（§4）。
//   3. data-rdx="on" 挂在 document 级容器（body），卸载时整体移除；F5 模式与 F4 的淡化/渐进披露
//      开关同样镜像到该容器，因为 styles.css 的选择器要求这些属性与 data-rdx="on" 处于同一元素（C6）。
//   4. 关闭、切换预设、卸载都走「先清理旧效果 → 再应用新效果」的原子流程，DOM 完全还原（C9）。

import { Notice, Plugin } from 'obsidian';
import type { FeatureToggles, PluginSettings } from './lib/types';
import { createDefaultSettings } from './lib/types';
import { clearWraps, forEachTextNode, isExcluded } from './lib/dom';
import { applyBionic, clearBionic } from './features/bionic';
import { applyFocus, clearFocus, installFocusInteraction } from './features/focus';
import { PRESET_ORDER, RdSettingsTab, applyPreset, sanitizeFeatures } from './settings';
import type { RdSettingsHost } from './settings';

/** 全局开关属性：styles.css 的所有规则都以它为作用域。 */
const ATTR_ON = 'data-rdx';
/** F5 呈现模式镜像属性（weight / color）。 */
const ATTR_BIO_MODE = 'data-rdx-bio-mode';
/** F4 淡化开关属性。 */
const ATTR_DIM = 'data-rdx-dim';
/** F4 渐进披露开关属性。 */
const ATTR_PROGRESSIVE = 'data-rdx-progressive';
/** 卸载时需清理的 data-rdx* 残留属性全集（C9 兜底）。 */
const RESIDUAL_ATTRS = [
  ATTR_ON,
  ATTR_BIO_MODE,
  ATTR_DIM,
  ATTR_PROGRESSIVE,
  'data-rdx-focus',
  'data-rdx-block',
  'data-rdx-peek',
];

const PREVIEW_SELECTOR = '.markdown-preview-view';
const SIZER_SELECTOR = '.markdown-preview-sizer';
const EDITOR_SELECTOR = '.cm-editor';

/** P1 阶段实际参与渲染的效果（F1 / F2 / F3 属 P2 / P3）。 */
const P1_FEATURES: Array<keyof FeatureToggles> = ['bionic', 'focus'];

/** 取异步帧调度器：优先宿主 window 的 rAF，其次全局 rAF，最后退化为 16ms 定时器。 */
function rafOf(anchor: Node | null): (cb: () => void) => void {
  const doc: Document | null = anchor
    ? anchor.ownerDocument
    : typeof document === 'undefined'
      ? null
      : document;
  const view = doc ? doc.defaultView : null;
  if (view && typeof view.requestAnimationFrame === 'function') {
    return (cb) => {
      view.requestAnimationFrame(() => cb());
    };
  }
  const g = globalThis as unknown as { requestAnimationFrame?: (cb: (t: number) => void) => number };
  if (typeof g.requestAnimationFrame === 'function') {
    return (cb) => {
      g.requestAnimationFrame!(() => cb());
    };
  }
  return (cb) => {
    setTimeout(cb, 16);
  };
}

/** §4：每个 STAGE 之后等待一次 requestAnimationFrame。 */
function nextFrame(anchor: Node | null): Promise<void> {
  const run = rafOf(anchor);
  return new Promise<void>((resolve) => {
    run(() => resolve());
  });
}

/** 把 post processor 的块级元素映射到 F4 需要的容器级 root（其直接子元素才是「块」）。 */
function resolveContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  const sizer = el.closest(SIZER_SELECTOR);
  if (sizer instanceof HTMLElement) return sizer;
  return el.parentElement;
}

/** 配置合并：只做逐段浅合并，遇到非法预设 / 非法组合时收敛到合法值（§6.2 入口校验）。 */
function mergeSettings(base: PluginSettings, patch: Partial<PluginSettings> | null): PluginSettings {
  const out: PluginSettings = { ...base };
  if (!patch || typeof patch !== 'object') return out;

  if (typeof patch.preset === 'string' && PRESET_ORDER.indexOf(patch.preset) >= 0) {
    out.preset = patch.preset;
  }
  if (patch.features && typeof patch.features === 'object') {
    out.features = { ...base.features, ...patch.features };
  }
  if (patch.bionic && typeof patch.bionic === 'object') {
    out.bionic = { ...base.bionic, ...patch.bionic };
  }
  if (patch.beeline && typeof patch.beeline === 'object') {
    out.beeline = { ...base.beeline, ...patch.beeline };
  }
  if (patch.pos && typeof patch.pos === 'object') {
    out.pos = { ...base.pos, ...patch.pos };
  }
  if (patch.chunk && typeof patch.chunk === 'object') {
    out.chunk = { ...base.chunk, ...patch.chunk };
  }
  if (patch.focus && typeof patch.focus === 'object') {
    out.focus = { ...base.focus, ...patch.focus };
  }

  out.features = sanitizeFeatures(out.features);
  return out;
}

export default class EnglishReadingPlugin extends Plugin implements RdSettingsHost {
  settings: PluginSettings = createDefaultSettings();

  /** 全局总开关（toggle-all）：false 时完全不干预 DOM。 */
  private enabled = false;
  private statusEl: HTMLElement | null = null;
  /** 已应用 F4 的容器集合，用于计算 document 级镜像属性。 */
  private containers = new Set<HTMLElement>();
  /** 每个容器的交互退订函数，卸载 / 重建时必须解绑。 */
  private unsubs = new Map<HTMLElement, () => void>();
  /** 待执行 F4 的容器（同一帧内合并）。 */
  private pending = new Set<HTMLElement>();
  private pendingFrame = false;
  /** 帧令牌：清理后令牌自增，使已排队的回调失效。 */
  private frameToken = 0;
  private refreshScheduled = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.enabled = this.hasActiveFeature();

    // 设置页先注册，保证设置改动能通过宿主契约触发重建。
    this.addSettingTab(new RdSettingsTab(this.app, this));

    // C1：Reading View 唯一渲染入口；§8 P1 门禁——不注册 editor extension，不触碰 CM6。
    this.registerMarkdownPostProcessor((el) => this.onPostProcess(el));

    this.registerCommands();

    this.statusEl = this.addStatusBarItem();
    this.registerDomEvent(this.statusEl, 'click', () => {
      void this.toggleAll();
    });

    this.syncRoot();
    this.updateStatus();
    // 插件启用前已经渲染好的阅读视图不会重跑 post processor，这里统一补一次渲染。
    this.refresh();
  }

  onunload(): void {
    // C9：停用插件后容器内不得残留 rdx-* 结构、无多余 span、无残留属性。
    this.teardownAll();
    this.enabled = false;
    this.clearResidual();
    this.syncRoot();
    this.statusEl = null;
  }

  // ---------------------------------------------------------------- 宿主契约

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** 配置变化后的统一重建入口：原子关闭旧效果 → 应用新效果。 */
  refresh(): void {
    if (this.refreshScheduled) return;
    this.refreshScheduled = true;
    nextFrame(null).then(() => {
      this.refreshScheduled = false;
      this.renderAll();
    });
  }

  // ---------------------------------------------------------------- 渲染管线

  /**
   * 单块渲染入口（registerMarkdownPostProcessor）。
   * P1 管线：STAGE 0 extract → STAGE 2 decorate-w（F5）→ STAGE 5 visibility（F4）。
   */
  private async onPostProcess(el: HTMLElement): Promise<void> {
    if (!el) return;
    // §8 P1：只处理 Reading View；Live Preview 的 DOM 归 CM6 所有（§2.9），此处不介入。
    if (el.closest(EDITOR_SELECTOR)) return;
    if (!this.enabled) return;

    // STAGE 0 extract：按 C7 排除区过滤，统计本块可标注文本节点。
    const count = this.extract(el);
    if (count > 0) {
      await nextFrame(el); // §4：STAGE 0 之后等待一帧

      // STAGE 2 decorate-w：F5 必须先于一切改变字宽的效果（§4 顺序锁）。
      if (this.settings.features.bionic) applyBionic(el, this.settings.bionic);
      else clearBionic(el);
    }

    // STAGE 5 visibility：F4 必须最后执行；容器级应用，跨块合并到同一帧并等待一帧后落地。
    this.scheduleVisibility(el);
  }

  /** STAGE 0：收集可标注文本节点数量（排除区内的文本一律跳过，C7）。 */
  private extract(root: HTMLElement): number {
    let count = 0;
    forEachTextNode(root, (node) => {
      const parent = node.parentElement;
      if (!parent) return;
      if (isExcluded(parent)) return;
      if (node.data.trim().length === 0) return;
      count += 1;
    });
    return count;
  }

  /** 把容器排入 F4 队列；同一帧内多个块的请求合并为一次应用。 */
  private scheduleVisibility(el: HTMLElement): void {
    const container = resolveContainer(el);
    if (!container) return;

    if (!this.settings.features.focus) {
      this.teardownFocus(container);
      return;
    }

    this.pending.add(container);
    if (this.pendingFrame) return;

    this.pendingFrame = true;
    const token = ++this.frameToken;
    nextFrame(container).then(() => {
      if (token !== this.frameToken) return;
      this.pendingFrame = false;
      const list = Array.from(this.pending);
      this.pending.clear();
      for (let i = 0; i < list.length; i += 1) this.applyVisibility(list[i]);
      this.syncRoot();
      this.updateStatus();
    });
  }

  /** STAGE 5：应用 F4 并（重新）安装交互；focus 每次重建状态后会解绑旧监听，故需在其后重装。 */
  private applyVisibility(container: HTMLElement): void {
    if (!container.isConnected) return;
    try {
      applyFocus(container, this.settings.focus);
      const off = installFocusInteraction(container, this.settings.focus);
      this.unsubs.set(container, off);
      this.containers.add(container);
    } catch (error) {
      console.warn('[english-reading] F4 应用失败：', error);
    }
  }

  /** 整篇重建：先清理一切旧效果，再按当前配置重新应用（§5.6 原子切换）。 */
  private renderAll(): void {
    this.teardownAll();

    const containers = this.collectContainers();
    if (this.enabled) {
      const bionicOn = this.settings.features.bionic;

      // STAGE 2 decorate-w：一次性覆盖整篇（applyBionic 幂等，先清后包）。
      for (let i = 0; i < containers.length; i += 1) {
        const container = containers[i];
        if (bionicOn) applyBionic(container, this.settings.bionic);
        else clearBionic(container);
      }
      this.syncRoot();

      // STAGE 5 visibility：F4 最后执行，逐容器排队并等待一帧落地。
      if (this.settings.features.focus) {
        for (let i = 0; i < containers.length; i += 1) this.scheduleVisibility(containers[i]);
      }
    }

    this.syncRoot();
    this.updateStatus();
  }

  /** 收集当前所有 Reading View 的容器级 root（存在 sizer 时以其为块容器）。 */
  private collectContainers(): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (typeof document === 'undefined') return out;
    const views = Array.from(document.querySelectorAll<HTMLElement>(PREVIEW_SELECTOR));
    for (let i = 0; i < views.length; i += 1) {
      const sizer = views[i].querySelector<HTMLElement>(SIZER_SELECTOR);
      out.push(sizer ?? views[i]);
    }
    return out;
  }

  // ---------------------------------------------------------------- 清理 / 还原

  private teardownFocus(container: HTMLElement): void {
    const off = this.unsubs.get(container);
    this.unsubs.delete(container);
    if (off) {
      try {
        off();
      } catch {
        // 单个容器解绑失败不应阻断其余清理
      }
    }
    clearFocus(container);
    this.containers.delete(container);
    this.pending.delete(container);
    this.syncRoot();
  }

  /** 清理全部效果：解绑交互、还原 F4 属性、移除 F5 / 其他包裹 span。 */
  private teardownAll(): void {
    this.frameToken += 1;
    this.pendingFrame = false;
    this.pending.clear();
    this.refreshScheduled = false;

    this.unsubs.forEach((off, container) => {
      try {
        off();
      } catch {
        // 忽略单点失败
      }
      clearFocus(container);
    });
    this.unsubs.clear();

    const targets = new Set<HTMLElement>(this.containers);
    const current = this.collectContainers();
    for (let i = 0; i < current.length; i += 1) targets.add(current[i]);
    targets.forEach((container) => {
      clearFocus(container);
      clearBionic(container);
      // 兜底：合并所有 rdx-* 包裹 span，保证文本节点与原 DOM 一致（A2）。
      clearWraps(container);
    });
    this.containers.clear();
  }

  /** 卸载兜底：清掉 document 级与任意元素上的 data-rdx* 残留属性。 */
  private clearResidual(): void {
    const body = document.body;
    if (body) {
      for (let i = 0; i < RESIDUAL_ATTRS.length; i += 1) body.removeAttribute(RESIDUAL_ATTRS[i]);
    }
    if (typeof document === 'undefined') return;
    const marked = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-rdx], [data-rdx-dim], [data-rdx-progressive], [data-rdx-focus], [data-rdx-block], [data-rdx-peek], [data-rdx-bio-mode]'
      )
    );
    for (let i = 0; i < marked.length; i += 1) {
      for (let j = 0; j < RESIDUAL_ATTRS.length; j += 1) marked[i].removeAttribute(RESIDUAL_ATTRS[j]);
    }
  }

  /**
   * 把运行态镜像到 document 级容器（C6）。
   * styles.css 的淡化 / 渐进披露选择器形如 [data-rdx="on"][data-rdx-dim="on"] .markdown-preview-sizer > …，
   * 要求 data-rdx-dim / data-rdx-progressive 与 data-rdx="on" 落在同一元素，因此由集成层负责镜像。
   */
  private syncRoot(): void {
    const body = document.body;
    if (!body) return;

    if (!this.enabled) {
      for (let i = 0; i < RESIDUAL_ATTRS.length; i += 1) body.removeAttribute(RESIDUAL_ATTRS[i]);
      return;
    }

    body.setAttribute(ATTR_ON, 'on');

    if (this.settings.features.bionic) body.setAttribute(ATTR_BIO_MODE, this.settings.bionic.mode);
    else body.removeAttribute(ATTR_BIO_MODE);

    if (this.settings.features.focus && this.hasDimmedContainer()) body.setAttribute(ATTR_DIM, 'on');
    else body.removeAttribute(ATTR_DIM);

    if (this.settings.features.focus && this.settings.focus.progressive) {
      body.setAttribute(ATTR_PROGRESSIVE, 'on');
    } else {
      body.removeAttribute(ATTR_PROGRESSIVE);
    }
  }

  private hasDimmedContainer(): boolean {
    let dimmed = false;
    this.containers.forEach((container) => {
      if (container.isConnected && container.hasAttribute(ATTR_DIM)) dimmed = true;
    });
    return dimmed;
  }

  // ---------------------------------------------------------------- 命令与状态栏

  private registerCommands(): void {
    this.addCommand({
      id: 'toggle-all',
      name: '切换全部效果总开关',
      callback: () => {
        void this.toggleAll();
      },
    });
    this.addCommand({
      id: 'cycle-preset',
      name: '循环切换阅读预设',
      callback: () => {
        void this.cyclePreset();
      },
    });
    this.addCommand({
      id: 'toggle-bionic',
      name: '切换仿生阅读（F5）',
      callback: () => {
        void this.toggleFeature('bionic');
      },
    });
    this.addCommand({
      id: 'toggle-focus',
      name: '切换专注遮罩（F4）',
      callback: () => {
        void this.toggleFeature('focus');
      },
    });
  }

  /** 全局总开关：关闭时立即还原 DOM，不修改持久化配置。 */
  private async toggleAll(): Promise<void> {
    this.enabled = !this.enabled;
    if (!this.enabled) {
      this.teardownAll();
      this.clearResidual();
      this.syncRoot();
      this.updateStatus();
      return;
    }
    this.renderAll();
  }

  private async cyclePreset(): Promise<void> {
    const index = PRESET_ORDER.indexOf(this.settings.preset);
    const next = PRESET_ORDER[(index + 1 + PRESET_ORDER.length) % PRESET_ORDER.length];

    applyPreset(this.settings, next);
    this.settings.features = sanitizeFeatures(this.settings.features);
    this.enabled = this.hasActiveFeature();
    await this.saveSettings();
    this.renderAll();

    const pending = this.pendingLabels();
    if (pending) {
      new Notice(`预设 ${next} 含未启用效果：${pending}（P2 / P3 阶段上线，当前仅应用 ${this.appliedLabels()}）`);
    }
  }

  private async toggleFeature(key: 'bionic' | 'focus'): Promise<void> {
    const next: FeatureToggles = { ...this.settings.features, [key]: !this.settings.features[key] };
    this.settings.features = sanitizeFeatures(next);
    this.settings.preset = 'custom'; // §6.3：手动改动即为 custom
    this.enabled = this.hasActiveFeature();
    await this.saveSettings();
    this.renderAll();
  }

  private updateStatus(): void {
    if (!this.statusEl) return;
    const preset = this.settings.preset;
    const applied = this.appliedLabels();
    this.statusEl.textContent = this.enabled
      ? `阅读增强: ${preset}（${applied}）`
      : `阅读增强: ${preset}（已关闭）`;
  }

  private hasActiveFeature(): boolean {
    for (let i = 0; i < P1_FEATURES.length; i += 1) {
      if (this.settings.features[P1_FEATURES[i]]) return true;
    }
    return false;
  }

  /** 已生效效果的简称，用于状态栏与提示。 */
  private appliedLabels(): string {
    const labels: string[] = [];
    if (this.settings.features.bionic) labels.push('F5');
    if (this.settings.features.focus) labels.push('F4');
    return labels.length > 0 ? labels.join('+') : '无';
  }

  /** 已勾选但当前阶段未实现的效果（避免静默失效）。 */
  private pendingLabels(): string {
    const f = this.settings.features;
    const labels: string[] = [];
    if (f.pos) labels.push('F1');
    if (f.chunk) labels.push('F3');
    if (f.beeline) labels.push('F2');
    return labels.join(' / ');
  }

  // ---------------------------------------------------------------- 配置读写

  private async loadSettings(): Promise<void> {
    let raw: Partial<PluginSettings> | null = null;
    try {
      raw = (await this.loadData()) as Partial<PluginSettings> | null;
    } catch (error) {
      console.warn('[english-reading] 读取配置失败，使用默认值：', error);
    }
    this.settings = mergeSettings(createDefaultSettings(), raw);
  }
}
