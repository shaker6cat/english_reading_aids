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

import { MarkdownView, Notice, Plugin } from 'obsidian';
import type { MarkdownPostProcessorContext } from 'obsidian';
import type { ChunkSettings, FeatureToggles, PluginSettings } from './lib/types';
import { BLOCK_CACHE_CAPACITY, createDefaultSettings } from './lib/types';
import type { Analyzer } from './lib/pos-analyzer';
import { CachedAnalyzer, loadAnalyzer } from './lib/pos-analyzer';
import { clearWraps, forEachTextNode, isExcluded } from './lib/dom';
import { resolveFeatures } from './lib/planner';
import { FEATURE_LABEL, applyFeatureToggle, describeViolations, normalizeFeatures } from './lib/mutex';
import { applyBionic, clearBionic } from './features/bionic';
import { applyBeeline, clearBeeline } from './features/beeline';
import { applyChunk, applyChunkAsync, clearChunk } from './features/chunk';
import { HttpBreakProvider } from './lib/vstf';
import { applyFocus, clearFocus, installFocusInteraction } from './features/focus';
import { applyPos, clearPos } from './features/pos';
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

/** F3 意群阶梯缩进引擎：'rule' = 内置规则引擎，'service' = 本地 HTTP 服务引擎。 */
type ChunkEngine = 'rule' | 'service';

/** F3 仅在阅读视图可用：编辑模式（source / live preview）下的悬停提示。 */
const CHUNK_READING_ONLY_HINT = '仅阅读视图可用';

/**
 * 规则引擎分支下重探本地服务的节流间隔（ms）。
 * 场景：Obsidian 先启动、spaCy 服务后启动；不重探则整场会话被固化为规则引擎。
 * 间隔取值需远大于探活 TTL（30s），避免每次渲染都打扰 /health。
 *
 * 已知限制（有意为之）：恢复由渲染事件驱动，不加 setInterval 定时自恢复。
 * 但纯渲染驱动会导致「用户静止读完一屏、期间服务起来了」永远切不回去，
 * 因此再补一条**用户动作驱动**的恢复通道（窗口重新获得焦点 / 页面恢复可见），
 * 见 reprobeEngineOnActivate()。两条通道共用同一探活入口，互不冲突。
 */
const ENGINE_REPROBE_MS = 60_000;

/** 用户动作触发重探的独立节流（ms）。
 * 场景：Obsidian 先起、spaCy 后起 —— 用户切回窗口那一刻就应立刻升级到服务引擎，而不是等 60s 或下一次渲染。
 * 取 5s：窗口切换场景下足够宽松，不会因反复切窗把 /health 打成高频请求。
 */
const ENGINE_FOCUS_REPROBE_MS = 5_000;

/** 失败态强制探活的独立限频（ms）。
 * 场景：/health 正常但 /candidates 持续失败（服务半死），此时每次渲染都会出现真实请求失败。
 * 该探活与上面的引擎重探窗口无关（后者只管「规则 → 服务」的升级），若不单独限频，
 * 失败态会退化为「每次渲染都打一次 /health」。取 5s：既压住密度，又让真掉线在一个窗口内完成降级。
 */
const HEALTH_PROBE_MIN_MS = 5_000;

/** P1 阶段实际参与渲染的效果（F1 / F2 / F3 / F4 / F5 全部就位）。 */
const P1_FEATURES: Array<keyof FeatureToggles> = ['beeline', 'bionic', 'chunk', 'focus', 'pos'];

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

/**
 * 把 post processor 的块级元素映射到 F4 需要的容器级 root（其直接子元素才是「块」）。
 *
 * D1 修复：只承认「已挂载且能命中最外层 sizer」的块。post processor 早期收到的块可能尚未
 * 插入文档，此时 closest 找不到 sizer，若回退到 el.parentElement 会得到一个游离父节点，
 * 其作为 containerPaths 的键与后续真实 sizer 永不相等，导致 F3/F4 全程判空（D1 根因）。
 * 未挂载一律返回 null，交由调用方跳过本次渲染（已挂载的块会在下一轮 post processor 中重入）。
 */
function resolveContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el || !el.isConnected) return null;
  const sizer = el.closest(SIZER_SELECTOR);
  return sizer instanceof HTMLElement ? sizer : null;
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

  // 互斥规范化不在这里做：由 loadSettings 调用 normalizeFeatures 统一处理，
  // 以便收集「本次修正了哪些项」并写回 data.json + 用 Notice 告知用户。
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
  /** F1 分析器（懒加载 + 块级缓存）；未启用 F1 时始终为 null，启动开销为 0。 */
  private posAnalyzer: Analyzer | null = null;
  /** 分析器加载中标记，避免同一帧内多次重复触发动态 import。 */
  private posAnalyzerLoading: Promise<Analyzer | null> | null = null;

  /**
   * F3 运行态开关（key = 笔记 sourcePath）。
   * 只存在于内存：不进 data.json、不写 saveData，Obsidian 重启后自然清零（默认关闭）。
   */
  private chunkSession = new Map<string, boolean>();
  /** 笔记 ↔ 容器映射：让「只刷新单篇笔记」成为可能。 */
  private noteContainers = new Map<string, HTMLElement>();
  /** 容器 → 笔记路径反查表（post processor 未带 sourcePath 时的兜底通道）。 */
  private containerPaths = new WeakMap<HTMLElement, string>();
  /** F3 当前引擎（默认规则引擎；探测到本地服务后切换）。 */
  private chunkEngine: ChunkEngine = 'rule';
  /**
   * P3 引擎切换的「待重排」标记。
   * 渲染链路内部切引擎时不能就地 refresh（会把正在进行的渲染撕成两半、写出双份结构），
   * 只置位；由 renderAll / renderNote 在收尾时统一补一次整篇重排，保证
   * 「状态栏口径」与「屏幕上实际的切块产物」不会长期不一致。
   */
  private engineDirty = false;
  /**
   * F3 服务引擎 provider（插件级单例）：
   * 规划缓存挂在实例上，切笔记 / 切块 / 重排都复用同一份缓存，未改动段落直接命中、0 次 POST /candidates。
   * 卸载时置 null 释放（缓存不落盘）。
   */
  private chunkProvider: HttpBreakProvider | null = null;
  /** 规则引擎分支下「服务重探」的节流时间戳（ms）；0 表示本次会话尚未重探过。 */
  private engineReprobeAt = 0;
  /** 服务引擎分支下「失败态强制探活」的节流时间戳（ms）；与 engineReprobeAt 相互独立。 */
  private healthProbeAt = 0;
  /** 用户动作（窗口聚焦 / 页面可见）触发重探的节流时间戳（ms）；与上面两个窗口相互独立。 */
  private focusReprobeAt = 0;
  /** 渲染代次：每次清理都自增，异步流程据此丢弃对已失效 DOM 的写入（C9 取消保护）。 */
  private renderEpoch = 0;
  /** F3 运行态按钮（状态栏）：阅读视图可点，编辑模式置灰。 */
  private chunkBtnEl: HTMLElement | null = null;
  /** D10：已打开设置页的刷新回调集合（外部入口改动配置后广播，见 notifySettingsChanged）。 */
  private settingsListeners = new Set<() => void>();

  async onload(): Promise<void> {
    await this.loadSettings();

    this.enabled = this.hasActiveFeature();

    // 设置页先注册，保证设置改动能通过宿主契约触发重建。
    this.addSettingTab(new RdSettingsTab(this.app, this));

    // C1：Reading View 唯一渲染入口；§8 P1 门禁——不注册 editor extension，不触碰 CM6。
    // context.sourcePath 是「按笔记会话级开关」的唯一身份来源，必须向下传递（原来被丢弃）。
    this.registerMarkdownPostProcessor((el, context) => this.onPostProcess(el, context));

    this.registerCommands();
    this.registerViewEvents();

    this.statusEl = this.addStatusBarItem();
    this.registerDomEvent(this.statusEl, 'click', () => {
      void this.toggleAll();
    });

    // F3 运行态按钮：阅读视图下可切换（激活高亮），编辑模式下置灰（仅阅读视图可用）。
    this.chunkBtnEl = this.addStatusBarItem();
    this.chunkBtnEl.classList.add('rdx-chunk-btn');
    this.registerDomEvent(this.chunkBtnEl, 'click', () => {
      void this.toggleChunkForActiveNote();
    });
    this.updateChunkButton();

    this.syncRoot();
    this.updateStatus();
    // F3 引擎探测：本地服务就绪则走服务，否则降级到规则引擎并在状态栏显示「引擎：规则」。
    void this.detectChunkEngine();
    // 用户动作驱动的引擎自愈：服务晚于 Obsidian 启动时，切回窗口 / 页面恢复可见即自动升级到服务引擎。
    // 刻意不用 setInterval —— 只在真实用户动作上探活，避免空转请求与既有「无定时器」约束冲突。
    this.registerDomEvent(window, 'focus', () => {
      void this.reprobeEngineOnActivate();
    });
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (!document.hidden) void this.reprobeEngineOnActivate();
    });
    // 插件启用前已经渲染好的阅读视图不会重跑 post processor，这里统一补一次渲染。
    this.refresh();
  }

  /**
   * 探测本地断句服务（127.0.0.1:8765/health）。
   * 未就绪时保持规则引擎，保证 F3 永远可用（服务不可用不阻塞阅读）。
   */
  private async detectChunkEngine(): Promise<void> {
    let engine: ChunkEngine = 'rule';
    try {
      const provider = this.getChunkProvider();
      const ready = await provider.probe();
      engine = ready === true ? 'service' : 'rule';
    } catch {
      engine = 'rule';
    }
    this.setChunkEngine(engine);
  }

  /**
   * 用户动作驱动的服务引擎恢复：当前仍是规则引擎时，强制探活本地服务，就绪则升级并立即重排。
   *
   * 为什么需要它：applyChunkTo 里的重探只在「发生渲染」时才跑。用户打开 Obsidian 时服务未起、
   * 随后启动 spaCy 服务，只要不再触发新渲染（静止阅读 / 只是滚动），就永远停在规则引擎 ——
   * 表现为「服务明明活着，状态栏还是引擎：规则」。本方法用窗口聚焦 / 页面可见这类真实用户动作补齐恢复通道。
   *
   * 幂等与开销：已是服务引擎直接返回；F3 未开启返回；5s 节流窗口内返回；探活走 probe(true) 绕过 30s TTL 缓存。
   */
  private async reprobeEngineOnActivate(): Promise<void> {
    if (this.chunkEngine === 'service') return;
    // 判据必须是「会话级 F3 是否有任一笔记开启」：features.chunk 在 loadSettings 里被恒置 false
    // （F3 不参与 data.json 持久化），拿它判断会让本方法永久短路。
    if (this.chunkSession.size === 0) return;
    const now = Date.now();
    if (this.focusReprobeAt !== 0 && now - this.focusReprobeAt < ENGINE_FOCUS_REPROBE_MS) return;
    this.focusReprobeAt = now;
    let ready = false;
    try {
      ready = (await this.getChunkProvider().probe(true)) === true;
    } catch {
      ready = false;
    }
    if (!ready) return;
    // 切引擎后由 setChunkEngine 统一触发整篇重排（P3 一致性契约），此处不再单独 refresh。
    this.setChunkEngine('service');
  }

  /**
   * 手动重探（命令面板「重新探测意群引擎」）：绕过 5s 节流与 30s TTL 缓存，把结果直接告诉用户。
   *
   * 为什么需要：引擎是自动探测的，界面上没有开关。服务没起时用户只会看到「引擎：规则」且
   * 无从知道原因；本命令给出一条明确的失败原因与恢复路径，就绪时立刻升级并按服务引擎重排。
   */
  private async rescanChunkEngineManually(): Promise<void> {
    let ready = false;
    try {
      ready = (await this.getChunkProvider().probe(true)) === true;
    } catch {
      ready = false;
    }
    if (!ready) {
      this.setChunkEngine('rule');
      new Notice('未探测到本地意群服务（127.0.0.1:8765）。启动服务：终端执行 tools/vstf-service/start.sh，然后重新执行本命令。', 8000);
      return;
    }
    this.setChunkEngine('service');
    this.focusReprobeAt = Date.now();
    new Notice('已切换到意群服务引擎（spaCy）');
  }

  /** 取插件级 provider 单例（懒创建）：缓存随插件生命周期存活，卸载即释放。 */
  private getChunkProvider(): HttpBreakProvider {
    if (!this.chunkProvider) this.chunkProvider = new HttpBreakProvider();
    return this.chunkProvider;
  }

  /** 切换 F3 引擎并同步状态栏 / F3 按钮提示（两者的文案都带引擎口径）。
   *  引擎未变时也照常刷新：调用方（如 detectChunkEngine）无需再各自补一次 updateStatus / updateChunkButton。
   *
   *  P3 一致性契约（2026-12-30）：
   *   - 引擎真的变化 → 状态栏 / 按钮更新后必须触发画面重排，否则会出现
   *     「状态栏：规则 / 屏幕：服务引擎切块产物」的长期不一致（真机缺陷 P3 根因）；
   *   - 渲染链路内部切换（applyChunkTo / applyChunkByService）传 `rerender:false`，
   *     因为该块本身会立刻按新引擎重绘，就地 refresh 会与在途渲染互相撕扯；
   *     这类切换只置 engineDirty，由 renderAll / renderNote 收尾时补一次整篇重排。
   */
  private setChunkEngine(engine: ChunkEngine, opts: { rerender?: boolean } = {}): void {
    const changed = this.chunkEngine !== engine;
    this.chunkEngine = engine;
    this.updateStatus();
    this.updateChunkButton();
    if (!changed) return;
    if (opts.rerender === false) {
      this.engineDirty = true;
      return;
    }
    this.refresh();
  }

  /** 收尾补排：渲染链路内部发生过引擎切换时，整篇再走一遍，让全篇产物与新引擎口径一致。 */
  private flushEngineDirty(): void {
    if (!this.engineDirty) return;
    this.engineDirty = false;
    this.refresh();
  }

  onunload(): void {
    // C9：停用插件后容器内不得残留 rdx-* 结构、无多余 span、无残留属性。
    this.teardownAll();
    this.enabled = false;
    this.clearResidual();
    this.syncRoot();
    // F3 会话态随之清零（本就不落盘）。
    this.chunkSession.clear();
    this.noteContainers.clear();
    // 服务引擎 provider 一并释放：规划缓存不跨插件生命周期存活。
    if (this.chunkProvider) this.chunkProvider.clearCache();
    this.chunkProvider = null;
    this.statusEl = null;
    this.chunkBtnEl = null;
    // P3：待重排标记随之作废，避免卸载后仍有排程把已释放的容器再拉回来。
    this.engineDirty = false;
    // D10：设置页订阅一并失效，避免卸载后仍持有回调。
    this.settingsListeners.clear();
  }

  // ---------------------------------------------------------------- 宿主契约

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * D10：设置页订阅入口（RdSettingsHost.subscribeSettings 的实现）。
   * 只供设置页在 display() 时注册，返回退订函数。
   */
  subscribeSettings(listener: () => void): () => void {
    this.settingsListeners.add(listener);
    return () => {
      this.settingsListeners.delete(listener);
    };
  }

  /**
   * D10：广播配置变更。
   * 仅由**非设置页入口**调用（命令面板 / 全开全关 / 切换预设 / 进入精读模式），
   * 设置页自身改动走 RdSettingsTab.commit() → display()，不经过这里，故不会形成回环。
   */
  private notifySettingsChanged(): void {
    if (this.settingsListeners.size === 0) return;
    this.settingsListeners.forEach((listener) => {
      try {
        listener();
      } catch (error) {
        console.error('[english-reading] 设置页刷新回调异常：', error);
      }
    });
  }

  /** 配置变化后的统一重建入口：原子关闭旧效果 → 应用新效果。 */
  refresh(): void {
    if (this.refreshScheduled) return;
    this.refreshScheduled = true;
    nextFrame(null).then(() => {
      this.refreshScheduled = false;
      void this.renderAll();
    });
  }

  // ---------------------------------------------------------------- 渲染管线

  /**
   * 单块渲染入口（registerMarkdownPostProcessor）。
   * P1 管线：STAGE 0 extract → STAGE 1.5 color（F2）→ STAGE 1.6 color（F1）→
   * STAGE 2 decorate-w（F5）→ STAGE 3 layout（F3）→ STAGE 5 visibility（F4）。
   * 互斥裁决集中在 resolveFeatures：F2 开启时 F5 / F1 被压制（F3 已正交，不再被压制），
   * 因此不会出现「先包裹 F5 再被 F2 覆盖」的脏 DOM。
   * F3 是否渲染改由「该块所属笔记的运行态」决定（chunkSession[sourcePath]）。
   */
  private async onPostProcess(el: HTMLElement, context?: MarkdownPostProcessorContext): Promise<void> {
    if (!el) return;
    // §8 P1：只处理 Reading View；Live Preview 的 DOM 归 CM6 所有（§2.9），此处不介入。
    if (el.closest(EDITOR_SELECTOR)) return;
    if (!this.enabled) return;

    // 笔记身份：post processor 的 sourcePath 是「单篇会话级开关」的唯一来源。
    const container = resolveContainer(el);
    const sourcePath = this.resolveSourcePath(context, container);
    if (container && container.isConnected && sourcePath) this.bindContainer(container, sourcePath);

    // C9 取消保护：任何 await 之后都必须复核「插件仍启用 / 节点仍在文档 / 代次未变」。
    const epoch = this.renderEpoch;

    // STAGE 0 extract：按 C7 排除区过滤，统计本块可标注文本节点。
    const count = this.extract(el);
    if (count > 0) {
      await nextFrame(el); // §4：STAGE 0 之后等待一帧
      if (this.isRenderStale(el, epoch)) return;

      const eff = resolveFeatures(this.settings.features, this.settings.bionic.mode);

      // STAGE 1.5 color：F2 必须在 F5 之前（§4 顺序锁 + color 通道独占）。
      if (eff.beeline) applyBeeline(el, this.settings.beeline);
      else clearBeeline(el);

      // STAGE 1.6 color：F1 词性高亮。必须在 F5 之前——F5 会把单词拆成「前缀 + 后缀」两个
      // 文本节点，跨节点的词无法整词包裹；先 F1 再 F5 可保证词边界完整。
      // 被裁决压制（F2 开启 / F5 处于 color 模式）时 eff.pos 为 false，此处只做还原、不写入。
      if (eff.pos) {
        const analyzer = await this.ensurePosAnalyzer();
        if (this.isRenderStale(el, epoch)) return;
        if (analyzer) applyPos(el, analyzer, this.settings.pos);
        else clearPos(el);
      } else {
        clearPos(el);
      }

      // STAGE 2 decorate-w：F5 必须先于一切改变字宽的效果（§4 顺序锁）。
      if (eff.bionic) applyBionic(el, this.settings.bionic);
      else clearBionic(el);

      // STAGE 3 layout：F3 意群阶梯缩进必须晚于 F5（F5 会拆散文本节点，需在其后定位 offset）、
      // 早于 F4（F4 最后执行）。判定依据是容器所属笔记的运行态，不是全局 features.chunk。
      if (this.isChunkEnabledForContainer(container)) await this.applyChunkTo(el);
      else clearChunk(el);
    }

    // STAGE 5 visibility：F4 必须最后执行；容器级应用，跨块合并到同一帧并等待一帧后落地。
    this.scheduleVisibility(el);
    // 单块渲染完成后刷新运行态按钮（阅读视图下应可点、编辑模式下应置灰）。
    this.updateChunkButton();
    this.updateStatus();
  }

  /** F3 渲染入口：service 引擎走异步 provider（内部逐块降级到规则），否则走规则引擎。 */
  private async applyChunkTo(root: HTMLElement): Promise<void> {
    if (this.chunkEngine === 'service') {
      await this.applyChunkByService(root);
      return;
    }

    // 规则引擎分支：节流重探本地服务（默认 60s 一次），服务晚于 Obsidian 启动时可自助恢复。
    // 重探在 STAGE 3 内 await 完成，保证「先 F3 后 F4」的顺序锁不被异步重排打破。
    // R3：先重探、再按结果二选一切块。升级成功时直接以服务引擎产出，不再「规则切一次 + 服务再切一次」，
    // 消除引擎升级瞬间对同一容器的重复重排（闪动 + 双倍工作量 + 重复候选请求）。
    if (this.consumeEngineReprobeSlot()) {
      const ready = await this.getChunkProvider().probe(true);
      if (ready && root.isConnected) {
        // rerender:false —— 本块紧接着就按服务引擎重绘，全篇一致性由 flushEngineDirty 收尾补排。
        this.setChunkEngine('service', { rerender: false });
        await this.applyChunkByService(root);
        return;
      }
    }
    applyChunk(root, this.settings.chunk);
  }

  /**
   * 服务引擎分支：把真实请求失败计数透出给引擎状态。
   * 探活缓存 TTL 30s 会让「刚掉线」仍返回旧 ok，因此一旦有真实请求失败就强制重探一次，
   * 重探仍不可用则把引擎降级为规则并刷新状态栏（真失败优先于探活缓存）。
   */
  private async applyChunkByService(root: HTMLElement): Promise<void> {
    const provider = this.getChunkProvider();
    let failures = 0;
    const observed = {
      sync: async (text: string, settings: ChunkSettings) => {
        try {
          return await provider.sync(text, settings);
        } catch (error) {
          failures += 1;
          throw error;
        }
      },
      // R2：预取失败也是「服务真实不可用」的证据（整体计 1 次，不按块数放大，避免单块偶发失败被放大成整篇降级）。
      prefetch: async (texts: readonly string[], settings: ChunkSettings) => {
        try {
          const filled = await provider.prefetch(texts, settings);
          if (provider.prefetchFailures > 0) failures += 1;
          return filled;
        } catch (error) {
          failures += 1;
          throw error;
        }
      },
    };
    await applyChunkAsync(root, this.settings.chunk, observed);
    if (failures === 0) return;
    // R1：失败态强制探活接独立限频（与 engineReprobeAt 的升级窗口无关），失败态 /health 密度 ≤ 1 次/窗口。
    if (this.consumeHealthProbeSlot() && (await provider.probe(true))) return;
    // 窗口内不再重复探活时按「服务不可用」处理：降级延迟最坏不超过一个 HEALTH_PROBE_MIN_MS 窗口。
    // 降级同时记账重探时间，避免「刚降级就立刻再探一次」造成连续两次 /health。
    this.engineReprobeAt = Date.now();
    // rerender:false —— 降级发生在本块渲染中途，全篇「服务产物 / 规则产物」混排由收尾补排统一。
    this.setChunkEngine('rule', { rerender: false });
  }

  /** 失败态强制探活节流：命中窗口返回 false（本次渲染不探活），否则记账并返回 true。 */
  private consumeHealthProbeSlot(): boolean {
    const now = Date.now();
    if (this.healthProbeAt !== 0 && now - this.healthProbeAt < HEALTH_PROBE_MIN_MS) return false;
    this.healthProbeAt = now;
    return true;
  }

  /** 重探节流：命中窗口返回 false（本次渲染不探活），否则记账并返回 true。 */
  private consumeEngineReprobeSlot(): boolean {
    const now = Date.now();
    if (this.engineReprobeAt !== 0 && now - this.engineReprobeAt < ENGINE_REPROBE_MS) return false;
    this.engineReprobeAt = now;
    return true;
  }

  /** 解析该块所属笔记的 sourcePath：优先 post processor context，其次容器反查表。 */
  private resolveSourcePath(
    context: MarkdownPostProcessorContext | undefined,
    container: HTMLElement | null
  ): string {
    const direct = context && typeof context.sourcePath === 'string' ? context.sourcePath : '';
    if (direct) return direct;
    if (container) {
      const known = this.containerPaths.get(container);
      if (known) return known;
    }
    return '';
  }

  /** 按笔记路径取容器：优先映射表，其次按 leaf 反查（D1 修复），最后回落激活视图。 */
  private containerOfNote(sourcePath: string): HTMLElement | null {
    const mapped = this.noteContainers.get(sourcePath);
    if (mapped && mapped.isConnected) return mapped;
    // D1 修复：复用 leaf 遍历反查容器，不再只依赖 noteContainers + 激活视图。
    const scanned = this.containerOfNoteByLeaves(sourcePath);
    if (scanned) return scanned;
    const view = this.activeMarkdownView();
    const file = view ? view.file : null;
    if (!view || !file || file.path !== sourcePath) return null;
    const root = view.containerEl ?? null;
    if (!root) return null;
    const sizer = root.querySelector<HTMLElement>(SIZER_SELECTOR);
    return sizer ?? root.querySelector<HTMLElement>(PREVIEW_SELECTOR);
  }

  /**
   * 遍历 markdown leaf（getLeavesOfType('markdown')），取路径匹配的 leaf 的容器级 root。
   *
   * v1.0 Known Limitation（KL-1）：该遍历天然含 popout 窗口的 leaf，
   * 但 v1.0 只保证主编辑区窗口的渲染链路（见 §3.5.1 KL-1），popout 内的渲染不保证生效。
   */
  private containerOfNoteByLeaves(sourcePath: string): HTMLElement | null {
    if (!sourcePath) return null;
    const views = this.markdownLeaves();
    for (let i = 0; i < views.length; i += 1) {
      const file = views[i].file;
      if (!file || typeof file.path !== 'string' || file.path !== sourcePath) continue;
      const root = views[i].containerEl;
      if (!root) continue;
      const sizer = root.querySelector<HTMLElement>(SIZER_SELECTOR);
      const found = sizer ?? root.querySelector<HTMLElement>(PREVIEW_SELECTOR);
      if (found && found.isConnected) return found;
    }
    return null;
  }

  /**
   * 由容器自下而上推导所属笔记路径：遍历 markdown leaf，containerEl.contains(container) 命中即返回。
   * 失败返回空串。与 containerOfNoteByLeaves 共用同一套 leaf 遍历口径。
   */
  private containerSourcePath(container: HTMLElement | null): string {
    if (!container) return '';
    const views = this.markdownLeaves();
    for (let i = 0; i < views.length; i += 1) {
      const root = views[i].containerEl;
      if (!root || !root.contains(container)) continue;
      const file = views[i].file;
      if (file && typeof file.path === 'string') return file.path;
    }
    return '';
  }

  /** 取全部 markdown leaf 的视图（含 popout leaf；渲染链路仍按 KL-1 只保证主窗口）。 */
  private markdownLeaves(): MarkdownView[] {
    const out: MarkdownView[] = [];
    try {
      const app = this.app as unknown as {
        workspace?: { getLeavesOfType?: (type: string) => unknown[] };
      };
      const ws = app && app.workspace ? app.workspace : null;
      if (!ws || typeof ws.getLeavesOfType !== 'function') return out;
      const leaves = ws.getLeavesOfType('markdown');
      if (!leaves || typeof leaves.length !== 'number') return out;
      for (let i = 0; i < leaves.length; i += 1) {
        const leaf = leaves[i] as { view?: unknown } | null;
        const view = leaf && leaf.view ? leaf.view : null;
        if (view instanceof MarkdownView) out.push(view);
      }
    } catch {
      return out;
    }
    return out;
  }

  /** 建立「笔记 ↔ 容器」双向映射（WeakMap 反查 + Map 正查）。 */
  private bindContainer(container: HTMLElement, sourcePath: string): void {
    this.containerPaths.set(container, sourcePath);
    this.noteContainers.set(sourcePath, container);
  }

  /** C9 取消保护：插件被关闭、节点脱离文档、或渲染代次已变，都视为过期写入。 */
  private isRenderStale(el: HTMLElement, epoch: number): boolean {
    if (!this.enabled) return true;
    if (epoch !== this.renderEpoch) return true;
    return !el.isConnected;
  }

  /** 取当前激活的 MarkdownView（编辑器 / 阅读视图都算），取不到返回 null。 */
  private activeMarkdownView(): MarkdownView | null {
    try {
      const ctor = MarkdownView as unknown;
      if (typeof ctor !== 'function') return null;
      const app = this.app as unknown as {
        workspace?: { getActiveViewOfType?: (type: unknown) => unknown };
      };
      const ws = app && app.workspace ? app.workspace : null;
      if (!ws || typeof ws.getActiveViewOfType !== 'function') return null;
      const view = ws.getActiveViewOfType(ctor);
      return view instanceof MarkdownView ? view : null;
    } catch {
      return null;
    }
  }

  /** 当前笔记的 sourcePath（无激活 MarkdownView 时返回空串）。 */
  private activeNotePath(): string {
    const view = this.activeMarkdownView();
    const file = view ? view.file : null;
    return file && typeof file.path === 'string' ? file.path : '';
  }

  /** 当前 leaf 是否处于阅读视图（preview）。 */
  private isReadingViewActive(): boolean {
    const view = this.activeMarkdownView();
    if (!view) return false;
    try {
      const mode = typeof view.getMode === 'function' ? view.getMode() : '';
      return mode === 'preview';
    } catch {
      return false;
    }
  }

  /** 按笔记路径读 F3 运行态（不存在即关闭）。 */
  private isChunkEnabledForPath(path: string): boolean {
    if (!path) return false;
    return this.chunkSession.get(path) === true;
  }

  /**
   * 按容器读 F3 运行态：三级回退（D1 修复）。
   * 1) containerPaths 反查；2) containerSourcePath 自下而上推导；3) activeNotePath 兜底。
   * 第 2 级命中即回写 bindContainer（自愈），弥补游离块造成的「键不一致」缺口。
   */
  private isChunkEnabledForContainer(container: HTMLElement | null): boolean {
    if (!container) return false;
    const known = this.containerPaths.get(container);
    if (known) return this.isChunkEnabledForPath(known);
    const derived = this.containerSourcePath(container);
    if (derived) {
      this.bindContainer(container, derived);
      return this.isChunkEnabledForPath(derived);
    }
    return this.isChunkEnabledForPath(this.activeNotePath());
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

  /**
   * F1 分析器懒加载入口：只有 F1 真正参与渲染时才会走到这里，
   * 关闭 F1 时 `loadAnalyzer()` 不会被调用，引擎代码不参与启动开销（§5.1 懒加载要求）。
   * 返回 null 表示加载失败（此时保持原 DOM，不产生任何词性 span）。
   */
  private ensurePosAnalyzer(): Promise<Analyzer | null> {
    if (this.posAnalyzer) return Promise.resolve(this.posAnalyzer);
    if (this.posAnalyzerLoading) return this.posAnalyzerLoading;

    const pending = loadAnalyzer()
      .then((inner: Analyzer) => {
        const cached = new CachedAnalyzer(inner, BLOCK_CACHE_CAPACITY);
        this.posAnalyzer = cached;
        this.posAnalyzerLoading = null;
        return cached as Analyzer | null;
      })
      .catch((error: unknown) => {
        console.warn('[english-reading] F1 引擎加载失败，本次不标注词性：', error);
        this.posAnalyzerLoading = null;
        return null;
      });
    this.posAnalyzerLoading = pending;
    return pending;
  }

  /** 整篇重建：先清理一切旧效果，再按当前配置重新应用（§5.6 原子切换）。 */
  private async renderAll(): Promise<void> {
    this.teardownAll();
    if (this.enabled) await this.renderContainers(this.collectContainers());
    this.syncRoot();
    this.updateStatus();
    this.updateChunkButton();
    // P3：渲染过程中若发生过引擎切换，收尾补一次整篇重排，收口「混排」状态。
    this.flushEngineDirty();
  }

  /**
   * 单篇重建：只清理并重建「指定笔记」的容器，其他已打开笔记的 DOM 完全不动。
   * 找不到容器时只刷新 UI 状态，不报错（笔记可能尚未进入阅读视图）。
   */
  private async renderNote(sourcePath: string): Promise<void> {
    const container = sourcePath ? this.containerOfNote(sourcePath) : null;
    if (!container) {
      this.syncRoot();
      this.updateStatus();
      this.updateChunkButton();
      return;
    }
    this.renderEpoch += 1; // 使在途的旧渲染失效，避免旧写入覆盖新结果（C9）。
    this.teardownContainers([container]);
    await this.renderContainers([container]);
    this.syncRoot();
    this.updateStatus();
    this.updateChunkButton();
    this.flushEngineDirty();
  }

  /**
   * 对给定容器执行 STAGE 1.5 → 3 → 5。
   * 互斥裁决只在此处求值一次；epoch 在 await 前后比对，过期则整批放弃写入。
   */
  private async renderContainers(containers: HTMLElement[]): Promise<void> {
    if (!this.enabled || containers.length === 0) return;
    const epoch = this.renderEpoch;

    const eff = resolveFeatures(this.settings.features, this.settings.bionic.mode);
    const analyzer = eff.pos ? await this.ensurePosAnalyzer() : null;
    if (!this.enabled || epoch !== this.renderEpoch) return;

    // STAGE 1.5 color：F2 在 F5 之前（applyBeeline 幂等，先清后着）。
    for (let i = 0; i < containers.length; i += 1) {
      if (eff.beeline) applyBeeline(containers[i], this.settings.beeline);
      else clearBeeline(containers[i]);
    }

    // STAGE 1.6 color：F1 全篇词性标注，仍在 F5 之前（保证词边界未被 F5 拆散）。
    for (let i = 0; i < containers.length; i += 1) {
      const container = containers[i];
      if (eff.pos && analyzer) applyPos(container, analyzer, this.settings.pos);
      else clearPos(container);
    }

    // STAGE 2 decorate-w：一次性覆盖整篇（applyBionic 幂等，先清后包）。
    for (let i = 0; i < containers.length; i += 1) {
      const container = containers[i];
      if (eff.bionic) applyBionic(container, this.settings.bionic);
      else clearBionic(container);
    }

    // STAGE 3 layout：F3 逐容器按「该容器所属笔记的运行态」判定，不读全局 features.chunk。
    for (let i = 0; i < containers.length; i += 1) {
      const container = containers[i];
      if (this.isChunkEnabledForContainer(container)) await this.applyChunkTo(container);
      else clearChunk(container);
    }
    if (!this.enabled || epoch !== this.renderEpoch) return;

    // STAGE 5 visibility：F4 最后执行，逐容器排队并等待一帧落地。
    if (this.settings.features.focus) {
      for (let i = 0; i < containers.length; i += 1) this.scheduleVisibility(containers[i]);
    }
  }

  /** 收集当前 Reading View 的容器级 root（v1.0 仅主编辑区窗口；存在 sizer 时以其为块容器）。 */
  private collectContainers(): HTMLElement[] {
    const out: HTMLElement[] = [];
    const docs = this.collectDocuments();
    for (let d = 0; d < docs.length; d += 1) {
      const views = Array.from(docs[d].querySelectorAll<HTMLElement>(PREVIEW_SELECTOR));
      for (let i = 0; i < views.length; i += 1) {
        const sizer = views[i].querySelector<HTMLElement>(SIZER_SELECTOR);
        out.push(sizer ?? views[i]);
      }
    }
    return out;
  }

  /**
   * 收集需要处理的 Document。
   *
   * v1.0 Known Limitation（KL-1）：仅支持主编辑区窗口（Main Workspace），popout 独立窗口暂不支持。
   * 这里保留跨 document 的收集（便于后续接线），但运行态同步链路
   * （syncRoot / clearResidual / hasDimmedContainer 等）只覆盖主 document，
   * popout 内的 F2/F3/F4/F5 不保证生效 —— 不得据此宣称支持多窗口。
   */
  private collectDocuments(): Document[] {
    const docs: Document[] = [];
    if (typeof document === 'undefined') return docs;
    docs.push(document);
    try {
      const app = this.app as unknown as {
        workspace?: { iterateAllLeaves?: (cb: (leaf: unknown) => void) => void };
      };
      const ws = app && app.workspace ? app.workspace : null;
      if (ws && typeof ws.iterateAllLeaves === 'function') {
        ws.iterateAllLeaves((leaf: unknown) => {
          const node = leaf as { view?: { containerEl?: { doc?: Document } } } | null;
          const doc = node && node.view && node.view.containerEl ? node.view.containerEl.doc : null;
          if (doc && docs.indexOf(doc) < 0) docs.push(doc);
        });
      }
    } catch {
      // 无法枚举其它 document 时退化为单文档模式（v1.0 主窗路径即单文档，不影响主窗口渲染）。
    }
    return docs;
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
    // C9：代次递增，使所有在途渲染（含 await 中的 F3 异步渲染）失效。
    this.renderEpoch += 1;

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
    this.teardownContainers(Array.from(targets));
    this.containers.clear();
  }

  /**
   * 对指定容器执行还原（顺序与渲染相反）：F4 → F5 → F2 → F1 → F3 → 兜底 span 合并。
   * F3 必须最后单独清：.rdx-vstf-line 容器会把整行节点搬进去，先 unwrap 再让 clearWraps 兜底，
   * 才能保证还原后 DOM 与未开启 F3 时等价（C9）。
   */
  private teardownContainers(containers: HTMLElement[]): void {
    for (let i = 0; i < containers.length; i += 1) {
      const container = containers[i];
      const off = this.unsubs.get(container);
      if (off) {
        try {
          off();
        } catch {
          // 忽略单点失败
        }
        this.unsubs.delete(container);
      }
      clearFocus(container);
      clearBionic(container);
      // F2 逐词着色 span 先精确回收（只认 .rdx-bl，不误伤 F5 的 span）。
      clearBeeline(container);
      // F1 词性 span 精确回收（只认 rdx-pos-*，span 内可能嵌套 F5 的 span，需原样上提）。
      clearPos(container);
      // F3 阶梯行容器 unwrap（行内节点原样上提），再做 span 兜底合并。
      clearChunk(container);
      // 兜底：合并所有 rdx-* 包裹 span，保证文本节点与原 DOM 一致（A2）。
      clearWraps(container);
    }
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
      id: 'toggle-beeline',
      name: '切换渐进色彩（F2）',
      callback: () => {
        void this.toggleFeature('beeline');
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
    this.addCommand({
      id: 'toggle-chunk',
      name: '切换意群阶梯缩进（F3，仅阅读视图）',
      callback: () => {
        void this.toggleChunkForActiveNote();
      },
    });
    this.addCommand({
      id: 'enter-focus-reading',
      name: '进入精读模式',
      callback: () => {
        void this.enterFocusReading();
      },
    });
    this.addCommand({
      id: 'rescan-chunk-engine',
      name: '重新探测意群引擎（切换到服务模式）',
      callback: () => {
        void this.rescanChunkEngineManually();
      },
    });
    this.addCommand({
      id: 'toggle-pos',
      name: '切换词性高亮（F1）',
      callback: () => {
        void this.toggleFeature('pos');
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
      this.notifySettingsChanged();
      return;
    }
    await this.renderAll();
    this.notifySettingsChanged();
  }

  private async cyclePreset(): Promise<void> {
    const index = PRESET_ORDER.indexOf(this.settings.preset);
    const next = PRESET_ORDER[(index + 1 + PRESET_ORDER.length) % PRESET_ORDER.length];

    applyPreset(this.settings, next);
    this.settings.features = sanitizeFeatures(this.settings.features, this.settings.bionic.mode);
    this.enabled = this.hasActiveFeature();
    await this.saveSettings();
    await this.renderAll();

    this.notifySettingsChanged();

    const pending = this.pendingLabels();
    if (pending) {
      new Notice(`预设 ${next} 含未启用效果：${pending}（P3 阶段上线，当前仅应用 ${this.appliedLabels()}）`);
    }
  }

  /**
   * 持久化效果（F2/F5/F4/F1）的开关。
   * F3 不在此列：它是按笔记的运行态开关（见 toggleChunkForActiveNote），不进 data.json。
   */
  private async toggleFeature(key: 'beeline' | 'bionic' | 'focus' | 'pos'): Promise<void> {
    // 与设置页共用 applyFeatureToggle：被互斥占用的开关拒绝开启，其余情况连带关闭互斥项。
    const target = this.settings.features[key] !== true;
    const result = applyFeatureToggle(this.settings.features, this.settings.bionic.mode, key, target);

    if (result.blocked !== null) {
      new Notice(`${FEATURE_LABEL[key]}不可开启：${result.blocked.reason}`);
      this.settings.features = result.features;
      this.enabled = this.hasActiveFeature();
      await this.saveSettings();
      await this.renderAll();
      this.notifySettingsChanged();
      return;
    }
    if (result.violations.length > 0) {
      new Notice(`互斥规则生效，已自动关闭 ${describeViolations(result.violations)}`);
    }

    this.settings.features = result.features;
    this.settings.preset = 'custom'; // §6.3：手动改动即为 custom
    this.enabled = this.hasActiveFeature();
    await this.saveSettings();
    await this.renderAll();
    this.notifySettingsChanged();
  }

  /**
   * F3 单篇开关：只影响「当前阅读视图里的那篇笔记」，状态存运行态 Map，不写 data.json。
   * 编辑模式（source / live preview）下拒绝执行并提示「仅阅读视图可用」。
   */
  private async toggleChunkForActiveNote(): Promise<void> {
    if (!this.isReadingViewActive()) {
      new Notice(`${CHUNK_READING_ONLY_HINT}（切换意群阶梯缩进）`);
      this.updateChunkButton();
      return;
    }
    const path = this.activeNotePath();
    if (!path) {
      new Notice('意群阶梯缩进：无法识别当前笔记，请先在阅读视图打开一篇笔记');
      return;
    }
    await this.setChunkForPath(path, this.isChunkEnabledForPath(path) !== true);
  }

  /** 设置某篇笔记的 F3 运行态并只刷新该笔记的容器。 */
  private async setChunkForPath(path: string, value: boolean): Promise<void> {
    if (value) this.chunkSession.set(path, true);
    else this.chunkSession.delete(path);
    if (value) {
      // 刚打开 F3：此刻探活最符合预期（服务活着就该走服务引擎），不受任何节流窗口约束。
      this.focusReprobeAt = 0;
      void this.reprobeEngineOnActivate();
    }
    // F3 参与渲染管线，总开关必须为 on，否则 onPostProcess 会直接返回。
    this.enabled = this.hasActiveFeature();
    this.updateChunkButton();
    await this.renderNote(path);
    new Notice(value ? '意群阶梯缩进已开启（仅本篇）' : '意群阶梯缩进已关闭（仅本篇）');
  }

  /**
   * 「进入精读模式」：确保当前叶子是 MarkdownView → 切到阅读视图 → 开 F3 + 开 F4。
   * 只保留 type:'markdown' 并改 state.mode='preview'，不用 type:'reading'；
   * 不提供反向自动切回编辑模式；非 MarkdownView（canvas / pdf / graph）一律提示并退出。
   */
  private async enterFocusReading(): Promise<void> {
    const view = this.activeMarkdownView();
    if (!view) {
      new Notice('进入精读模式：当前视图不是 Markdown 笔记，已取消');
      return;
    }
    const file = view.file;
    if (!file) {
      new Notice('进入精读模式：当前笔记尚未落盘，已取消');
      return;
    }
    const leaf = view.leaf as unknown as { setViewState?: (state: unknown) => Promise<void> } | null;
    if (!leaf || typeof leaf.setViewState !== 'function') {
      new Notice('进入精读模式：找不到可切换的叶子，已取消');
      return;
    }

    if (!this.isReadingViewActive()) {
      try {
        await leaf.setViewState({ type: 'markdown', state: { file, mode: 'preview' } });
      } catch (error) {
        console.warn('[english-reading] 切换到阅读视图失败：', error);
        new Notice('进入精读模式：切换到阅读视图失败');
        return;
      }
    }

    this.chunkSession.set(file.path, true);
    this.settings.features.focus = true;
    this.settings.preset = 'custom';
    this.enabled = this.hasActiveFeature();
    await this.saveSettings();
    await this.renderAll();
    this.notifySettingsChanged();
    new Notice('已进入精读模式：阅读视图 + F3 意群阶梯缩进 + F4 专注');
  }

  private updateStatus(): void {
    if (!this.statusEl) return;
    const preset = this.settings.preset;
    const applied = this.appliedLabels();
    const engine = `｜引擎：${this.chunkEngine === 'service' ? '服务' : '规则'}`;
    this.statusEl.textContent = this.enabled
      ? `阅读增强: ${preset}（${applied}）${engine}`
      : `阅读增强: ${preset}（已关闭）`;
  }

  /** 状态栏 F3 按钮：阅读视图可切换（激活高亮），编辑模式置为禁用态。 */
  private updateChunkButton(): void {
    const btn = this.chunkBtnEl;
    if (!btn) return;
    const reading = this.isReadingViewActive();
    const path = this.activeNotePath();
    const on = reading && this.isChunkEnabledForPath(path);
    btn.toggleClass('is-active', on);
    btn.toggleClass('is-disabled', !reading);
    btn.setAttribute('aria-disabled', reading ? 'false' : 'true');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = reading
      ? `意群阶梯缩进（F3）：${on ? '已开启' : '未开启'}（仅本篇）｜引擎：${this.chunkEngine === 'service' ? '服务' : '规则'}`
      : CHUNK_READING_ONLY_HINT;
    btn.textContent = on ? 'F3 开' : 'F3';
  }

  /** 监听叶子切换：同步按钮/状态栏，并补渲染新激活笔记的 F3 会话态。 */
  private registerViewEvents(): void {
    try {
      const app = this.app as unknown as {
        workspace?: {
          on?: (name: string, cb: (...args: unknown[]) => void) => unknown;
          offref?: (ref: unknown) => void;
        };
      };
      const ws = app && app.workspace ? app.workspace : null;
      if (!ws || typeof ws.on !== 'function' || typeof ws.offref !== 'function') return;
      const ref = ws.on('active-leaf-change', () => this.onActiveLeafChange());
      // E6：宿主方法必须保留接收者，解构后裸调用会丢 this（offref 内部依赖 this._），
      // 清理回调抛错会中断 Plugin.unload()，导致设置页 tab 注销被跳过、再次启用后出现重复条目。
      this.register(() => ws.offref?.(ref));
    } catch {
      // 事件不可用时退化为「点击时现算」，不影响功能
    }
  }

  private onActiveLeafChange(): void {
    this.updateChunkButton();
    this.updateStatus();
    const path = this.activeNotePath();
    if (path && this.isReadingViewActive()) void this.renderNote(path);
  }

  private hasActiveFeature(): boolean {
    for (let i = 0; i < P1_FEATURES.length; i += 1) {
      if (this.settings.features[P1_FEATURES[i]]) return true;
    }
    // F3 走运行态会话，任一笔记开启即视为有生效效果。
    let chunkOn = false;
    this.chunkSession.forEach((value) => {
      if (value) chunkOn = true;
    });
    return chunkOn;
  }

  /**
   * 已生效效果的简称，用于状态栏与提示（按互斥裁决后的实际生效状态输出）。
   * F3 不再读全局配置，改读「当前笔记的运行态」，避免状态栏与实际 DOM 不一致。
   */
  private appliedLabels(): string {
    const eff = resolveFeatures(this.settings.features, this.settings.bionic.mode);
    const labels: string[] = [];
    if (eff.beeline) labels.push('F2');
    if (eff.bionic) labels.push('F5');
    if (eff.pos) labels.push('F1');
    if (this.isChunkEnabledForPath(this.activeNotePath())) labels.push('F3');
    if (eff.focus) labels.push('F4');
    return labels.length > 0 ? labels.join('+') : '无';
  }

  /**
   * 已勾选但当前版本未实现的效果（避免静默失效）；被互斥压制不计入未实现。
   * F1 已在 P1 落地，此列表当前为空，保留结构供后续阶段扩展。
   */
  private pendingLabels(): string {
    return '';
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
    // F3 已改为「按笔记的会话级开关」：不参与 data.json 持久化。
    // 旧配置文件里的 features.chunk=true 在这里被就地清空（不写回，避免冷启动噪声写盘）。
    this.settings.features.chunk = false;
    await this.correctLoadedMutex();
  }

  /**
   * 冷启动规范化：旧 data.json 里可能存在互斥同开的非法组合（历史版本遗留或手工编辑），
   * 这里按 mutex.ts 的规则表修正、立即写回持久化，并用 Notice 告知具体修正了什么（只提示一次）。
   * 合法项一律保留，不被本次修正波及。
   */
  private async correctLoadedMutex(): Promise<void> {
    const result = normalizeFeatures(this.settings.features, this.settings.bionic.mode);
    if (result.violations.length === 0) return;

    this.settings.features = result.features;
    await this.saveSettings();
    const reason = result.violations[0].reason;
    new Notice(`阅读增强配置存在互斥组合，已自动修正并保存：关闭 ${describeViolations(result.violations)}。原因：${reason}`);
  }
}
