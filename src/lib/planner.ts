// 颜色通道裁决层 —— 互斥规则的运行期兜底（§6.1 / §6.2）
// 设计要点：
//   1. 互斥关系的数据声明在 src/lib/mutex.ts（MUTEX_RULES），本文件不再自行维护 if 规则；
//      resolveFeatures 直接按规则表收敛，因此「数据层已置 false」与「运行期压制」结果必然一致。
//   2. 保留压制语义作为最后兜底（防御性）：即使调用方绕过所有状态入口直接改写 features，
//      渲染阶段拿到的仍是一份合法快照，不会出现两个功能同时占用 color 通道。
//   3. 纯函数实现，不读取全局状态、不依赖 obsidian 包。

import type { BionicMode, FeatureToggles } from './types';
import { normalizeFeatures } from './mutex';

export {
  FEATURE_LABEL,
  FEATURE_SHORT,
  MUTEX_RULES,
  applyFeatureToggle,
  describeViolations,
  lockReason,
  lockedKeys,
  normalizeFeatures,
} from './mutex';
export type {
  LockInfo,
  MutexLock,
  MutexRule,
  MutexRuleId,
  MutexViolation,
  NormalizeResult,
  ToggleResult,
} from './mutex';

/** 当前占用 color 通道的功能。 */
export type ColorChannelOwner = 'beeline' | 'bionic' | 'pos' | null;

/**
 * F5 只有在 color 模式下才占用 color 通道；weight（加粗）模式与 F1 不冲突，可共存。
 * 该判定需要 bionic.mode，故下列函数增加可选的第二参数；省略时按 'weight' 处理，
 * 旧的单参调用行为完全不变。
 */
function bionicOwnsColor(features: FeatureToggles, bionicMode: BionicMode): boolean {
  return features.bionic === true && bionicMode === 'color';
}

/**
 * 返回本次渲染实际生效的特征快照（最后兜底）。
 * 实现方式：按 MUTEX_RULES 收敛（F2 开启 → F5 / F1 / F3 关闭；F5 color → F1 关闭），
 * 与设置层写入 data.json 的规范化共用同一套规则，正常情况下不会出现「开关为 true 却被压制」。
 */
export function resolveFeatures(features: FeatureToggles, bionicMode: BionicMode = 'weight'): FeatureToggles {
  return normalizeFeatures(features, bionicMode).features;
}

/** 谁在占用 color 通道（并列时按 F2 > F5(color 模式) > F1 的优先级报出唯一归属）。 */
export function colorChannelOwner(features: FeatureToggles, bionicMode: BionicMode = 'weight'): ColorChannelOwner {
  if (features.beeline) return 'beeline';
  if (bionicOwnsColor(features, bionicMode)) return 'bionic';
  if (features.pos) return 'pos';
  return null;
}

/** 该项在配置中已勾选但被裁决压制（用于状态栏与提示，不产生 DOM 写入）。 */
export function isSuppressed(
  features: FeatureToggles,
  key: keyof FeatureToggles,
  bionicMode: BionicMode = 'weight',
): boolean {
  return features[key] === true && resolveFeatures(features, bionicMode)[key] === false;
}
