// 插件集成层 —— 设置页
// 规格来源：技术报告 §5.6（设置与交互）、§5.7（配置默认值）、§6.1/§6.2（F2 独占）、§6.3（预设）。
// 约束：C6 外观只走 CSS 变量（--rdx-*），本文件不注入任何样式；C9 每次改动后由宿主 refresh() 原子重建渲染。
// 说明：本文件与 src/lib、src/features 无反向依赖，宿主（main.ts）只是 RdSettingsHost 的实现方。

import { App, Notice, Plugin, PluginSettingTab, Setting } from 'obsidian';
import type { BionicMode, FeatureToggles, PluginSettings, PresetName } from './lib/types';
import { createDefaultSettings } from './lib/types';

/**
 * 设置页与插件宿主之间的最小契约。
 * 设置页只通过这三个成员读写状态，不直接触碰渲染层，保证「保存 → 重建渲染」的单一出口。
 */
export interface RdSettingsHost {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
  refresh(): void;
}

/** §6.3：只允许 scan / decode / flow / custom。 */
export const PRESET_ORDER: PresetName[] = ['scan', 'decode', 'flow', 'custom'];

/** 预设显示名（下拉项文案）。 */
export const PRESET_LABEL: Record<PresetName, string> = {
  scan: 'scan 快速扫读（F5 + F4）',
  decode: 'decode 精读解码（F1 + F3 + F4）',
  flow: 'flow 流畅连贯（F2 + F4）',
  custom: 'custom 自定义',
};

/** §6.3 预设与 features 组合的固定映射（custom 保留用户现状）。 */
export const PRESET_FEATURES: Record<'scan' | 'decode' | 'flow', FeatureToggles> = {
  scan: { bionic: true, focus: true, beeline: false, pos: false, chunk: false },
  decode: { bionic: false, focus: true, beeline: false, pos: true, chunk: true },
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
    desc: 'P2 阶段启用，当前版本不生效。启用后与 F2 互斥（同占 color 通道）。',
    available: false,
  },
  {
    key: 'chunk',
    name: 'F3 意群断句',
    desc: 'P2 阶段启用，当前版本不生效。启用后与 F2 互斥。',
    available: false,
  },
  {
    key: 'beeline',
    name: 'F2 Beeline',
    desc: 'P3 阶段启用，当前版本不生效。启用后独占 color 通道，F1 / F3 / F5 会被自动关闭。',
    available: false,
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
 * §6.2 F2 独占规则：beeline 一旦启用，color 通道归其独占，F1 / F3 / F5 必须关闭。
 * 返回修复后的副本（不改入参），并在发生修复时 console.warn 一次（A7 断言依赖此告警）。
 */
export function sanitizeFeatures(features: FeatureToggles): FeatureToggles {
  const next: FeatureToggles = { ...features };
  if (!next.beeline) return next;

  const conflicts: string[] = [];
  if (next.pos) {
    next.pos = false;
    conflicts.push('F1');
  }
  if (next.chunk) {
    next.chunk = false;
    conflicts.push('F3');
  }
  if (next.bionic) {
    next.bionic = false;
    conflicts.push('F5');
  }
  if (conflicts.length > 0) {
    warnOnce(
      'beeline-exclusive',
      `F2（Beeline）独占 color 通道，已自动关闭冲突项：${conflicts.join(' / ')}（SPEC §6.1 / §6.2）`
    );
  }
  return next;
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
    new Setting(containerEl).setName('英语阅读增强').setHeading();
    containerEl
      .createEl('p')
      .setText(
        '当前阶段 P1（仅 Reading View）：已实现 F5 仿生阅读与 F4 专注遮罩。所有改动立即保存并重建渲染，关闭后 DOM 完全还原。'
      );

    // ---- 预设（§6.3）----
    new Setting(containerEl)
      .setName('阅读预设')
      .setDesc(
        'scan 快速扫读（F5 + F4）｜decode 精读解码（F1 + F3 + F4）｜flow 流畅连贯（F2 + F4）｜custom 自定义。切换预设先清理旧效果再应用新效果（§5.6 原子切换）。'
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

    // ---- 功能开关 ----
    new Setting(containerEl).setName('功能开关').setHeading();
    for (let i = 0; i < FEATURE_ROWS.length; i += 1) {
      const row = FEATURE_ROWS[i];
      new Setting(containerEl)
        .setName(row.name)
        .setDesc(row.desc)
        .addToggle((tg) => {
          tg.setValue(s.features[row.key]);
          tg.setDisabled(!row.available);
          tg.onChange((value) => {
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
    s.features = sanitizeFeatures(s.features);
    await this.commit(true);

    const pending = this.pendingLabels();
    if (pending) {
      new Notice(`预设 ${preset} 含未启用效果：${pending}（P2 / P3 阶段上线）`);
    }
  }

  private async onFeatureChange(key: keyof FeatureToggles, value: boolean): Promise<void> {
    const s = this.host.settings;
    const next: FeatureToggles = { ...s.features };

    if (value) {
      // §6.1 / §6.2：F2 与 F1 / F3 / F5 互斥；用户显式开启某一侧时，先关闭另一侧。
      if (key === 'beeline') {
        if (next.pos || next.chunk || next.bionic) {
          next.pos = false;
          next.chunk = false;
          next.bionic = false;
          new Notice('F2（Beeline）独占 color 通道，已关闭 F1 / F3 / F5');
        }
      } else if (next.beeline) {
        next.beeline = false;
        new Notice('F1 / F3 / F5 与 F2（Beeline）颜色通道冲突，已关闭 F2');
      }
    }
    next[key] = value;

    s.features = sanitizeFeatures(next);
    s.preset = 'custom'; // §6.3：手动改动即为 custom
    await this.commit(true);
  }

  private async onBionicChange(patch: Partial<PluginSettings['bionic']>): Promise<void> {
    const s = this.host.settings;
    s.bionic = { ...s.bionic, ...patch };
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

  /** 当前配置中已打开但 P1 尚未实现的效果，用于提示而非静默失效。 */
  private pendingLabels(): string {
    const f = this.host.settings.features;
    const out: string[] = [];
    if (f.pos) out.push('F1');
    if (f.chunk) out.push('F3');
    if (f.beeline) out.push('F2');
    return out.join(' / ');
  }
}

export default RdSettingsTab;
