// 互斥规则表 —— 功能互斥关系的单一事实来源（§6.1 / §6.2）
// 设计要点：
//   1. 互斥关系以「数据」声明（MUTEX_RULES），不在 settings.ts / main.ts / planner.ts 里散落 if 判断。
//   2. 本模块只做状态收敛：互斥项在数据层被置为 false（可持久化），planner 的压制分支仅作最后兜底。
//   3. 纯函数实现，不读取全局状态、不依赖 obsidian 包，可在 Node 中直接单测。
//   4. 收敛是单向的（只会把开关置 false，永不置 true），因此「F5 从 color 切回 weight」不会自动恢复 F1。

import type { BionicMode, FeatureToggles } from './types';

/** 规则标识（用于测试与调试定位）。 */
export type MutexRuleId = 'beeline-exclusive' | 'bionic-color-owns';

/** 一条锁定关系：锚点生效时，该功能必须为 false，并给出面向用户的原因文案。 */
export interface MutexLock {
  key: keyof FeatureToggles;
  reason: string;
}

/** 一条互斥规则：锚点条件 + 被其占用的功能清单。 */
export interface MutexRule {
  id: MutexRuleId;
  /** 锚点是否生效（成立时其 locks 全部必须为 false）。 */
  active(features: FeatureToggles, bionicMode: BionicMode): boolean;
  locks: MutexLock[];
}

/** 功能简称（提示文案使用）。 */
export const FEATURE_SHORT: Record<keyof FeatureToggles, string> = {
  beeline: 'F2',
  bionic: 'F5',
  pos: 'F1',
  chunk: 'F3',
  focus: 'F4',
};

/** 功能全称（Notice / 设置页使用）。 */
export const FEATURE_LABEL: Record<keyof FeatureToggles, string> = {
  beeline: 'F2 Beeline',
  bionic: 'F5 仿生阅读',
  pos: 'F1 词性高亮',
  chunk: 'F3 意群断句',
  focus: 'F4 专注遮罩',
};

/**
 * 规则表（唯一来源）。
 * - beeline-exclusive：F2 独占 color 通道，开启时 F5 / F1 必须关闭；
 * - bionic-color-owns：F5 处于 color 模式时同样占用 color 通道，F1 必须关闭。
 * F4 与 color 通道无关，任何规则都不锁定它。
 * F3（意群阶梯缩进）自 v0.2 起改为**块级结构 + 按笔记会话级开关**，不占用 color 通道、
 * 不改任何字符，可与 F2 / F1 / F4 / F5 正交叠加，故不再被任何规则锁定。
 */
export const MUTEX_RULES: readonly MutexRule[] = [
  {
    id: 'beeline-exclusive',
    active: (features) => features.beeline === true,
    locks: [
      { key: 'bionic', reason: '与 F2（Beeline）互斥：F2 独占 color 通道，两者不能同时开启。' },
      { key: 'pos', reason: '与 F2（Beeline）互斥：F2 独占 color 通道，两者不能同时开启。' },
    ],
  },
  {
    id: 'bionic-color-owns',
    active: (features, bionicMode) => features.bionic === true && bionicMode === 'color',
    locks: [
      {
        key: 'pos',
        reason: 'F5 处于 color 模式时不可用：color 通道被 F5 占用，把 F5 切回 weight 后可手动重新开启。',
      },
    ],
  },
];

/** 一次规范化中被修正的一条记录。 */
export interface MutexViolation {
  ruleId: MutexRuleId;
  key: keyof FeatureToggles;
  reason: string;
}

/** 规范化结果。 */
export interface NormalizeResult {
  /** 收敛后的新副本（不修改入参）。 */
  features: FeatureToggles;
  /** 本次被强制关闭的项（为空表示原状态合法）。 */
  violations: MutexViolation[];
}

/** 规则只做「关闭」，每轮至少关掉一项，两轮足够；上限仅作防御。 */
const MAX_ROUNDS = 4;

/**
 * 把互斥组收敛到合法状态：反复应用规则直到没有新的关闭动作（规则只关不开，必然终止）。
 * 例：beeline=true 且 bionic=true 时会先关掉 bionic，随后 bionic-color-owns 自动失效。
 */
export function normalizeFeatures(
  features: FeatureToggles,
  bionicMode: BionicMode = 'weight'
): NormalizeResult {
  const next: FeatureToggles = { ...features };
  const violations: MutexViolation[] = [];

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    let dirty = false;
    for (let i = 0; i < MUTEX_RULES.length; i += 1) {
      const rule = MUTEX_RULES[i];
      if (!rule.active(next, bionicMode)) continue;
      for (let j = 0; j < rule.locks.length; j += 1) {
        const lock = rule.locks[j];
        if (next[lock.key] !== true) continue;
        next[lock.key] = false;
        violations.push({ ruleId: rule.id, key: lock.key, reason: lock.reason });
        dirty = true;
      }
    }
    if (!dirty) break;
  }

  return { features: next, violations };
}

/** 当前状态下被占用的功能清单（设置页用：disabled + 原因文案）。 */
export interface LockInfo {
  ruleId: MutexRuleId;
  key: keyof FeatureToggles;
  reason: string;
}

/** 列出当前状态下所有被锁定的功能（与开关当前值无关，只取决于锚点状态）。 */
export function lockedKeys(
  features: FeatureToggles,
  bionicMode: BionicMode = 'weight'
): LockInfo[] {
  const out: LockInfo[] = [];
  for (let i = 0; i < MUTEX_RULES.length; i += 1) {
    const rule = MUTEX_RULES[i];
    if (!rule.active(features, bionicMode)) continue;
    for (let j = 0; j < rule.locks.length; j += 1) {
      const lock = rule.locks[j];
      out.push({ ruleId: rule.id, key: lock.key, reason: lock.reason });
    }
  }
  return out;
}

/** 单个功能的锁定原因；未被锁定返回 null。 */
export function lockReason(
  features: FeatureToggles,
  bionicMode: BionicMode,
  key: keyof FeatureToggles
): string | null {
  const list = lockedKeys(features, bionicMode);
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].key === key) return list[i].reason;
  }
  return null;
}

/** 一次开关操作的结果。 */
export interface ToggleResult {
  /** 收敛后的 features。 */
  features: FeatureToggles;
  /** 因本次操作被连带关闭的互斥项。 */
  violations: MutexViolation[];
  /** 请求开启的项被互斥规则禁止时为原因文案，此时该开关保持 false。 */
  blocked: MutexLock | null;
}

/**
 * 统一的开关入口：设置页开关、toggle-* 命令、预设切换都走这里，
 * 保证「互斥项在数据层不可能同时成立」且各入口结果完全一致。
 */
export function applyFeatureToggle(
  features: FeatureToggles,
  bionicMode: BionicMode,
  key: keyof FeatureToggles,
  value: boolean
): ToggleResult {
  if (value === true) {
    const reason = lockReason(features, bionicMode, key);
    if (reason) {
      // 被互斥占用的开关不允许打开：仅把现存非法组合收敛掉，不修改目标开关。
      const clean = normalizeFeatures(features, bionicMode);
      return { features: clean.features, violations: clean.violations, blocked: { key, reason } };
    }
  }

  const next: FeatureToggles = { ...features, [key]: value };
  const clean = normalizeFeatures(next, bionicMode);
  return { features: clean.features, violations: clean.violations, blocked: null };
}

/** 把被修正项渲染成「F5/F1/F3」形式，供 Notice 使用。 */
export function describeViolations(violations: MutexViolation[]): string {
  const seen: string[] = [];
  for (let i = 0; i < violations.length; i += 1) {
    const label = FEATURE_SHORT[violations[i].key];
    if (seen.indexOf(label) < 0) seen.push(label);
  }
  return seen.join('/');
}
