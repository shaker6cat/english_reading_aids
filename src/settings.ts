// 插件集成层 —— 设置页
// 规格来源：技术报告 §5.6（设置与交互）、§5.7（配置默认值）、§6.1/§6.2（F2 独占）、§6.3（预设）。
// 约束：C6 外观只走 CSS 变量（--rdx-*），本文件不注入任何样式；C9 每次改动后由宿主 refresh() 原子重建渲染。
// 说明：本文件与 src/lib、src/features 无反向依赖，宿主（main.ts）只是 RdSettingsHost 的实现方。

import { App, Notice, Plugin, PluginSettingTab, Setting } from 'obsidian';
import type { BionicMode, FeatureToggles, PluginSettings, PosClassToggles, PosScope, PresetName } from './lib/types';
import { createDefaultSettings } from './lib/types';
import { FEATURE_LABEL, applyFeatureToggle, describeViolations, lockedKeys, normalizeFeatures } from './lib/mutex';

/**
 * 设置页与插件宿主之间的最小契约。
 * 设置页只通过这三个成员读写状态，不直接触碰渲染层，保证「保存 → 重建渲染」的单一出口。
 */
export interface RdSettingsHost {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
  refresh(): void;
  /**
   * D10：可选的反向通知通道。
   * 宿主的**非设置页入口**（命令面板、全开全关、切换预设、进入精读模式）改动配置后，
   * 调用已注册的 listener，让已打开的设置页同步重建 —— 否则勾选框与真实配置脱节。
   * 返回退订函数。宿主未实现时，设置页退化为「重新打开时才刷新」。
   */
  subscribeSettings?(listener: () => void): () => void;
}

/** §6.3：只允许 scan / decode / flow / custom。 */
export const PRESET_ORDER: PresetName[] = ['scan', 'decode', 'flow', 'custom'];

/** 预设显示名（下拉项文案）。 */
export const PRESET_LABEL: Record<PresetName, string> = {
  scan: 'scan 快速扫读（F5 + F4）',
  decode: 'decode 精读解码（F1 + F4）',
  flow: 'flow 流畅连贯（F2 + F4）',
  custom: 'custom 自定义',
};

/** §6.3 预设与 features 组合的固定映射（custom 保留用户现状）。 */
export const PRESET_FEATURES: Record<'scan' | 'decode' | 'flow', FeatureToggles> = {
  scan: { bionic: true, focus: true, beeline: false, pos: false, chunk: false },
  decode: { bionic: false, focus: true, beeline: false, pos: true, chunk: false },
  flow: { bionic: false, focus: true, beeline: true, pos: false, chunk: false },
};

/** 功能开关在设置页中的行定义。 */
interface FeatureRow {
  key: keyof FeatureToggles;
  name: string;
  desc: string;
  /** false 表示该效果尚未在当前阶段启用（P1 只有 F5 / F4）。 */
  available: boolean;
}

const FEATURE_ROWS: FeatureRow[] = [
  {
    key: 'bionic',
    name: 'F5 仿生阅读',
    desc: '词首加重以形成注视点；前缀长度 k = ceil(len × ratio)，在 STAGE 2 执行，早于其他效果。',
    available: true,
  },
  {
    key: 'focus',
    name: 'F4 专注遮罩',
    desc: '按视口中心线淡化非焦点块，可用方向键与 J 键切换/展开；在 STAGE 5 执行，晚于其他效果。',
    available: true,
  },
  {
    key: 'pos',
    name: 'F1 词性高亮',
    desc: '按词标注词性，仅对实词（名词 / 动词 / 形容词 / 副词）着色，功能词保持原样。在 STAGE 1.6 执行，早于 F5；与 F2 互斥，F5 处于 color 模式时也让出 color 通道。',
    available: true,
  },
  {
    key: 'chunk',
    name: 'F3 意群阶梯缩进',
    desc: '阅读视图下按意群把段落切成块级行（span.rdx-vstf-line，display:block + padding-left 阶梯缩进），层级由断点前的语法标记推导（介词/从属连词 +1，并列连词不入栈，上限 3 级 × 16px）；在 STAGE 3 执行，晚于 F5、早于 F4，不占用 color 通道，可与 F1 / F2 / F4 / F5 叠加。开关为**按笔记的会话级状态**（不进 data.json，重启后回到关闭）。',
    available: true,
  },
  {
    key: 'beeline',
    name: 'F2 Beeline',
    desc: '按词序在色相通道上渐进着色，形成「从暖到冷」的阅读进度引导；在 STAGE 1.5 执行，早于 F5。独占 color 通道：开启时 F1 / F5 会被自动关闭并写入配置。',
    available: true,
  },
];

/** 冲突告警去重，避免拖拽滑块或反复切换时刷屏。 */
const warned = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[english-reading] ${message}`);
}

/**
 * §6.2 互斥规范化：委托 mutex.ts 的规则表（单一事实来源），把互斥项在数据层置为 false。
 * 返回修复后的副本（不改入参），并在发生修复时 console.warn 一次。
 */
export function sanitizeFeatures(features: FeatureToggles, bionicMode: BionicMode = 'weight'): FeatureToggles {
  const result = normalizeFeatures(features, bionicMode);
  if (result.violations.length > 0) {
    warnOnce(
      'mutex-exclusive',
      `互斥规则生效，已自动关闭冲突项：${describeViolations(result.violations)}（SPEC §6.1 / §6.2）`
    );
  }
  return result.features;
}

/** 按 §6.3 把预设落到配置上；custom 不改动 features。 */
export function applyPreset(settings: PluginSettings, preset: PresetName): void {
  settings.preset = preset;
  if (preset === 'custom') return;
  settings.features = { ...PRESET_FEATURES[preset] };
}

/**
 * 「英语阅读增强」设置页。
 * 所有控件改动后立即 saveSettings() + refresh()，保证 data.json 与实际渲染一致（A9）。
 */
export class RdSettingsTab extends PluginSettingTab {
  private readonly host: RdSettingsHost;
  /** D10：宿主反向通知的退订函数；display 重建前必先退订，hide 时释放，避免重复订阅与泄漏。 */
  private unsubSettings: (() => void) | null = null;
  /** D10：合并同一微任务内的多次通知，避免连续状态变更触发多次整页重建。 */
  private reloadScheduled = false;

  constructor(app: App, host: RdSettingsHost) {
    // Obsidian 的 PluginSettingTab 只接受 Plugin 实例；宿主可能是任何实现了 RdSettingsHost 的对象，
    // 这里按最小契约收敛，避免设置页反向依赖 main.ts（防止循环 import）。
    super(app, host as unknown as Plugin);
    this.host = host;
  }

  display(): void {
    const { containerEl } = this;
    const s = this.host.settings;

    containerEl.empty();
    // D10：每次重建都重新绑定宿主更新（内部先退订旧订阅，幂等）。
    this.bindHostUpdates();
    new Setting(containerEl).setName('英语阅读增强').setHeading();
    containerEl
      .createEl('p')
      .setText(
        '当前阶段 P1（仅 Reading View）：已实现 F1 词性高亮、F2 渐进色彩、F3 意群阶梯缩进、F5 仿生阅读与 F4 专注遮罩。互斥关系由 src/lib/mutex.ts 的规则表统一声明：F2 开启时 F1 / F5 会被自动关闭并写入配置（不是临时压制），F5 处于 color 模式时 F1 会被自动关闭；被占用的开关在下方显示为禁用并注明原因，F3 / F4 均可与其它效果叠加。F3 的开关是按笔记的会话级状态（阅读视图下用工具栏或命令切换，不进 data.json，重启后回到关闭）。所有改动立即保存并重建渲染，关闭后 DOM 完全还原。'
      );

    // ---- 预设（§6.3）----
    new Setting(containerEl)
      .setName('阅读预设')
      .setDesc(
        'scan 快速扫读（F5 + F4）｜decode 精读解码（F1 + F4）｜flow 流畅连贯（F2 + F4）｜custom 自定义。切换预设先清理旧效果再应用新效果（§5.6 原子切换）。F3 意群阶梯缩进不参与任何预设，需在阅读视图下按笔记单独开启。'
      )
      .addDropdown((dd) => {
        for (let i = 0; i < PRESET_ORDER.length; i += 1) {
          const name = PRESET_ORDER[i];
          dd.addOption(name, PRESET_LABEL[name]);
        }
        dd.setValue(s.preset);
        dd.onChange((value) => {
          void this.onPresetChange(value as PresetName);
        });
      });

    // ---- 功能开关（互斥项置灰并附原因，随状态实时刷新）----
    new Setting(containerEl).setName('功能开关').setHeading();
    // §6.2 锁定集合：一次算出当前状态下所有被互斥占用的开关，逐项判定不再重复求值。
    const lockList = lockedKeys(s.features, s.bionic.mode);
    const lockedKeySet = new Set<keyof FeatureToggles>();
    const lockedReasonMap = new Map<keyof FeatureToggles, string>();
    for (let i = 0; i < lockList.length; i += 1) {
      const item = lockList[i];
      lockedKeySet.add(item.key);
      if (!lockedReasonMap.has(item.key)) lockedReasonMap.set(item.key, item.reason);
    }
    for (let i = 0; i < FEATURE_ROWS.length; i += 1) {
      const row = FEATURE_ROWS[i];
      // F3 是「按笔记的会话级开关」，不进 data.json，因此这里不给持久化勾选框，
      // 只展示说明；真实开关在阅读视图下的状态栏按钮 / 命令里操作。
      if (row.key === 'chunk') {
        new Setting(containerEl).setName(row.name).setDesc(row.desc);
        continue;
      }
      // 锁定原因来自规则表：锚点（F2 / F5-color）生效时，被占用项一律禁用并显示具体原因。
      const locked = lockedKeySet.has(row.key) ? lockedReasonMap.get(row.key) ?? '' : null;
      const disabled = !row.available || locked !== null;
      new Setting(containerEl)
        .setName(row.name)
        .setDesc(locked !== null ? `${row.desc}\n不可用：${locked}` : row.desc)
        .addToggle((tg) => {
          tg.setValue(s.features[row.key]);
          tg.setDisabled(disabled);
          tg.onChange((value) => {
            // 守卫：命中锁定集合即回填 UI 并放弃本次改动，避免禁用态被旁路触发。
            if (lockedKeySet.has(row.key)) {
              tg.setValue(s.features[row.key]);
              // 提示唯一出口在 onFeatureChange（applyFeatureToggle 的 blocked 分支）：
              // 此处若也弹一条，同一次点击会出现两条语义重复的提示（真机缺陷 P4）。
              if (value) void this.onFeatureChange(row.key, value);
              return;
            }
            void this.onFeatureChange(row.key, value);
          });
        });
    }

    // ---- F5 参数（§5.5）----
    new Setting(containerEl).setName('F5 仿生阅读').setHeading();
    new Setting(containerEl)
      .setName('呈现模式')
      .setDesc(
        'weight：字重加粗（font-weight 700 + font-synthesis: none，不支持时回退描边）；color：改用颜色通道，避免 reflow，但与 F1 / F2 的颜色通道互斥。'
      )
      .addDropdown((dd) => {
        dd.addOption('weight', 'weight 字重');
        dd.addOption('color', 'color 颜色');
        dd.setValue(s.bionic.mode);
        dd.onChange((value) => {
          void this.onBionicChange({ mode: value as BionicMode });
        });
      });

    new Setting(containerEl)
      .setName('前缀比例')
      .setDesc(
        `仅对字母数大于短词阈值的词生效，前缀长度 = ceil(字母数 × 比例)，并受前缀上限封顶。当前比例 ${s.bionic.ratio.toFixed(2)}。`
      )
      .addSlider((sl) => {
        sl.setLimits(0.2, 0.7, 0.01);
        sl.setValue(s.bionic.ratio);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBionicChange({ ratio: value });
        });
      });

    new Setting(containerEl)
      .setName('前缀长度上限')
      .setDesc('长词最多加重几个字符，避免长词前缀过长挤压阅读节奏。')
      .addSlider((sl) => {
        sl.setLimits(1, 10, 1);
        sl.setValue(s.bionic.maxPrefix);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBionicChange({ maxPrefix: Math.round(value) });
        });
      });

    // 短词整词加粗阈值：B 缺陷修复 —— 短词不再被跳过，而是整词加粗（§5.5 len ≤ 3）
    new Setting(containerEl)
      .setName('短词整词加粗阈值')
      .setDesc(
        `字母数 ≤ 该值的词整词加粗、不做分割；设为 0 表示不启用整词加粗。当前 ${s.bionic.minWordLength}（默认 3）。`
      )
      .addSlider((sl) => {
        sl.setLimits(0, 6, 1);
        sl.setValue(s.bionic.minWordLength);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBionicChange({ minWordLength: Math.round(value) });
        });
      });

    // ---- F2 参数（§5.2 Beeline）----
    new Setting(containerEl).setName('F2 Beeline 渐进色彩').setHeading();
    new Setting(containerEl)
      .setName('起点色相')
      .setDesc(
        `块内第一个词取此色相，建议暖色（红橙黄，0–60 或 330–360）。当前 ${s.beeline.hueStart}°。`
      )
      .addSlider((sl) => {
        sl.setLimits(0, 360, 1);
        sl.setValue(s.beeline.hueStart);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBeelineChange({ hueStart: Math.round(value) });
        });
      });

    new Setting(containerEl)
      .setName('终点色相')
      .setDesc(
        `块内最后一个词取此色相，建议冷色（青蓝，180–260）。与起点同值时全块单色。当前 ${s.beeline.hueEnd}°。`
      )
      .addSlider((sl) => {
        sl.setLimits(0, 360, 1);
        sl.setValue(s.beeline.hueEnd);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBeelineChange({ hueEnd: Math.round(value) });
        });
      });

    new Setting(containerEl)
      .setName('饱和度')
      .setDesc(`所有词的饱和度百分比；过低偏灰、过高刺眼。当前 ${s.beeline.saturation}%。`)
      .addSlider((sl) => {
        sl.setLimits(10, 90, 1);
        sl.setValue(s.beeline.saturation);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBeelineChange({ saturation: Math.round(value) });
        });
      });

    new Setting(containerEl)
      .setName('亮度')
      .setDesc(
        `所有词的亮度百分比；深色主题建议 45–60，浅色主题建议 35–50。当前 ${s.beeline.lightness}%。`
      )
      .addSlider((sl) => {
        sl.setLimits(20, 80, 1);
        sl.setValue(s.beeline.lightness);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onBeelineChange({ lightness: Math.round(value) });
        });
      });

    new Setting(containerEl)
      .setName('每句复位')
      .setDesc('开启后每个句子都从起点色相重新推进；关闭则整块（含跨句）连续推进到终点色相。')
      .addToggle((tg) => {
        tg.setValue(s.beeline.resetPerSentence);
        tg.onChange((value) => {
          void this.onBeelineChange({ resetPerSentence: value });
        });
      });

    // ---- F1 参数（§5.1 词性高亮）----
    new Setting(containerEl).setName('F1 词性高亮').setHeading();
    new Setting(containerEl)
      .setName('总开关')
      .setDesc(
        'colorize 关闭时不产生任何词性 span（与功能开关的 F1 开关区别在于：此处可临时停色而保留自定义配色）。'
      )
      .addToggle((tg) => {
        tg.setValue(s.pos.colorize);
        tg.onChange((value) => {
          void this.onPosChange({ colorize: value });
        });
      });

    new Setting(containerEl)
      .setName('着色范围')
      .setDesc('content：仅实词（名词 / 动词 / 形容词 / 副词）；all：实词加上其他有实义的词类。')
      .addDropdown((dd) => {
        dd.addOption('content', 'content 仅实词');
        dd.addOption('all', 'all 尽量全标注');
        dd.setValue(s.pos.scope);
        dd.onChange((value) => {
          void this.onPosChange({ scope: value as PosScope });
        });
      });

    // 四类实词可单独关闭：关闭后该类词不被包装，阅读更克制。
    const posClassRows: Array<{ key: keyof PosClassToggles; name: string; desc: string }> = [
      { key: 'noun', name: '名词 noun', desc: 'class rdx-pos-noun，颜色取 CSS 变量 --rdx-pos-noun。' },
      { key: 'verb', name: '动词 verb', desc: 'class rdx-pos-verb，颜色取 CSS 变量 --rdx-pos-verb。' },
      { key: 'adj', name: '形容词 adj', desc: 'class rdx-pos-adj，颜色取 CSS 变量 --rdx-pos-adj。' },
      { key: 'adv', name: '副词 adv', desc: 'class rdx-pos-adv，颜色取 CSS 变量 --rdx-pos-adv。' },
    ];
    for (let i = 0; i < posClassRows.length; i += 1) {
      const row = posClassRows[i];
      new Setting(containerEl)
        .setName(row.name)
        .setDesc(row.desc)
        .addToggle((tg) => {
          tg.setValue(s.pos.classes[row.key]);
          tg.onChange((value) => {
            void this.onPosClassesChange(row.key, value);
          });
        });
    }

    new Setting(containerEl)
      .setName('标注功能词')
      .setDesc(
        '默认关闭（保持阅读干净）。开启后冠词 / 介词 / 连词 / 代词 / 助动词会以 rdx-pos-func 弱化标注，颜色取 --rdx-pos-func。'
      )
      .addToggle((tg) => {
        tg.setValue(s.pos.markFunctionWords);
        tg.onChange((value) => {
          void this.onPosChange({ markFunctionWords: value });
        });
      });

    // ---- F3 参数（§5.3）----
    new Setting(containerEl).setName('F3 意群断句').setHeading();
    new Setting(containerEl)
      .setName('每段最少词数')
      .setDesc(`一个意群片段至少包含的词数，不足时与相邻片段合并。当前 ${s.chunk.minWordsPerChunk}。`)
      .addSlider((sl) => {
        sl.setLimits(2, 4, 1);
        sl.setValue(s.chunk.minWordsPerChunk);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onChunkChange({ minWordsPerChunk: Math.round(value) });
        });
      });

    new Setting(containerEl)
      .setName('每段最多词数')
      .setDesc(`一个意群片段最多包含的词数，超出时在语义边界处断行。当前 ${s.chunk.maxWordsPerChunk}。`)
      .addSlider((sl) => {
        sl.setLimits(3, 10, 1);
        sl.setValue(s.chunk.maxWordsPerChunk);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onChunkChange({ maxWordsPerChunk: Math.round(value) });
        });
      });

    // ---- F4 参数（§5.4）----
    new Setting(containerEl).setName('F4 专注遮罩').setHeading();
    new Setting(containerEl)
      .setName('淡化强度')
      .setDesc(`非焦点块的文字不透明度，当前 ${Math.round(s.focus.dimLevel * 100)}%。`)
      .addSlider((sl) => {
        sl.setLimits(0.1, 0.9, 0.05);
        sl.setValue(s.focus.dimLevel);
        sl.setDynamicTooltip();
        sl.onChange((value) => {
          void this.onFocusChange({ dimLevel: value });
        });
      });

    new Setting(containerEl)
      .setName('渐进披露')
      .setDesc('开启后仅显示焦点块及其相邻块，其余块隐藏；按 J 键逐块展开。打印时强制关闭（C10）。')
      .addToggle((tg) => {
        tg.setValue(s.focus.progressive);
        tg.onChange((value) => {
          void this.onFocusChange({ progressive: value });
        });
      });

    new Setting(containerEl)
      .setName('阅读视图内生效')
      .setDesc('开启表示 Editor / Live Preview 内不启用 F4（P1 仅 Reading View，建议保持开启）。')
      .addToggle((tg) => {
        tg.setValue(s.focus.disableInEditor);
        tg.onChange((value) => {
          void this.onFocusChange({ disableInEditor: value });
        });
      });

    // ---- 恢复默认（§5.7）----
    new Setting(containerEl)
      .setName('恢复默认设置')
      .setDesc('还原为 §5.7 默认值：预设 scan（F5 + F4），ratio 0.42，maxPrefix 5，dimLevel 0.3。')
      .addButton((btn) => {
        btn.setButtonText('恢复默认');
        btn.onClick(() => {
          void this.onReset();
        });
      });
  }

  /** 保存 + 重建渲染；rerender 用于控件显隐/勾选态需要同步刷新的场景（拖拽滑块不重建）。 */
  private async commit(rerender: boolean): Promise<void> {
    await this.host.saveSettings();
    this.host.refresh();
    if (rerender) this.display();
  }

  private async onPresetChange(preset: PresetName): Promise<void> {
    const s = this.host.settings;
    applyPreset(s, preset);
    s.features = sanitizeFeatures(s.features, s.bionic.mode);
    await this.commit(true);

    const pending = this.pendingLabels();
    if (pending) {
      new Notice(`预设 ${preset} 含未启用效果：${pending}（P2 / P3 阶段上线）`);
    }
  }

  private async onFeatureChange(key: keyof FeatureToggles, value: boolean): Promise<void> {
    const s = this.host.settings;
    // 统一入口：互斥裁决与 toggle-* 命令共用 applyFeatureToggle，两条路径结果必然一致。
    const result = applyFeatureToggle(s.features, s.bionic.mode, key, value);

    if (result.blocked !== null) {
      // 被互斥占用的开关不允许打开（正常情况下已 disabled，此处兜底）。
      new Notice(`${FEATURE_LABEL[key]}不可开启：${result.blocked.reason}`);
      s.features = result.features;
      await this.commit(true);
      return;
    }
    if (result.violations.length > 0) {
      new Notice(`互斥规则生效，已自动关闭 ${describeViolations(result.violations)}`);
    }

    s.features = result.features;
    s.preset = 'custom'; // §6.3：手动改动即为 custom
    await this.commit(true);
  }

  private async onBeelineChange(patch: Partial<PluginSettings['beeline']>): Promise<void> {
    const s = this.host.settings;
    s.beeline = { ...s.beeline, ...patch };
    await this.commit(false);
  }

  private async onBionicChange(patch: Partial<PluginSettings['bionic']>): Promise<void> {
    const s = this.host.settings;
    s.bionic = { ...s.bionic, ...patch };
    // F5 切到 color 模式会占用 color 通道：F1 在数据层被强制关闭（不是临时压制）。
    // 反之切回 weight 只解除限制，不自动恢复 F1（避免隐式行为）。
    if (patch.mode !== undefined) {
      const result = normalizeFeatures(s.features, s.bionic.mode);
      if (result.violations.length > 0) {
        s.features = result.features;
        new Notice(
          `F5 已切到 color 模式并占用 color 通道，已自动关闭 ${describeViolations(result.violations)}；把 F5 切回 weight 后需手动重新开启。`
        );
      }
    }
    await this.commit(patch.mode !== undefined);
  }

  private async onChunkChange(patch: Partial<PluginSettings['chunk']>): Promise<void> {
    const s = this.host.settings;
    s.chunk = { ...s.chunk, ...patch };
    await this.commit(false);
  }

  private async onPosChange(patch: Partial<PluginSettings['pos']>): Promise<void> {
    const s = this.host.settings;
    s.pos = { ...s.pos, ...patch };
    await this.commit(patch.scope !== undefined || patch.markFunctionWords !== undefined);
  }

  private async onPosClassesChange(key: keyof PosClassToggles, value: boolean): Promise<void> {
    const s = this.host.settings;
    s.pos = { ...s.pos, classes: { ...s.pos.classes, [key]: value } };
    await this.commit(false);
  }

  private async onFocusChange(patch: Partial<PluginSettings['focus']>): Promise<void> {
    const s = this.host.settings;
    s.focus = { ...s.focus, ...patch };
    await this.commit(false);
  }

  private async onReset(): Promise<void> {
    this.host.settings = createDefaultSettings();
    await this.commit(true);
    new Notice('已恢复默认设置（预设 scan：F5 + F4）');
  }

  /**
   * 已勾选但当前版本未实现的效果，用于提示而非静默失效。
   * F1 已在 P1 落地，此列表当前为空，保留结构供后续阶段扩展。
   */
  /**
   * D10：订阅宿主的外部状态变更。
   * 回调只做「整页重建」——display() 内的 setValue 不会触发 onChange，
   * 因此不会与设置页自身的 commit 形成回环；外部入口也不走 commit，双向无循环。
   */
  private bindHostUpdates(): void {
    if (this.unsubSettings !== null) {
      this.unsubSettings();
      this.unsubSettings = null;
    }
    const subscribe = this.host.subscribeSettings;
    if (typeof subscribe !== 'function') return;
    this.unsubSettings = subscribe.call(this.host, () => {
      if (this.reloadScheduled) return;
      this.reloadScheduled = true;
      void Promise.resolve().then(() => {
        this.reloadScheduled = false;
        // 设置页已关闭时 display 仍会重建到游离容器，故仅在容器仍挂在文档上时重建。
        if (this.containerEl && this.containerEl.isConnected !== false) this.display();
      });
    });
  }

  /** D10：设置页关闭时释放订阅，避免宿主持有已销毁的 tab。 */
  hide(): void {
    if (this.unsubSettings !== null) {
      this.unsubSettings();
      this.unsubSettings = null;
    }
  }

  private pendingLabels(): string {
    return '';
  }
}

export default RdSettingsTab;
