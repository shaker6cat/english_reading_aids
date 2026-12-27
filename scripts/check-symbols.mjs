#!/usr/bin/env node
/**
 * scripts/check-symbols.mjs — 阶段符号校验
 *
 * 用法：node scripts/check-symbols.mjs S1
 *
 * required：模式必须在目标文件中命中（说明改动已落地）
 * forbidden：模式不得命中（说明旧逻辑已移除）
 * 断言的是「代码形态」，不能替代行为测试；行为由 T1/T2 覆盖。
 */

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = process.argv[2];

if (!stage) {
  console.error('[symbols] 缺少阶段参数，例：node scripts/check-symbols.mjs S1');
  process.exit(2);
}

const cfgPath = path.join(ROOT, 'test', 'symbols.json');
if (!existsSync(cfgPath)) {
  console.error(`[symbols] 配置缺失: ${cfgPath}`);
  process.exit(2);
}
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const rule = cfg.stages[stage];

if (!rule) {
  console.log(`[symbols] 阶段 ${stage} 无符号校验规则，跳过（不算失败）`);
  process.exit(0);
}

console.log(`[symbols] 阶段 ${stage} — ${rule.goal}`);
let failed = 0;

const readSrc = (rel) => {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) return null;
  return readFileSync(abs, 'utf8');
};

for (const r of rule.required || []) {
  const src = readSrc(r.file);
  if (src == null) {
    console.log(`  ✗ 文件不存在: ${r.file}`);
    failed++;
    continue;
  }
  const hit = new RegExp(r.pattern, 'm').test(src);
  console.log(`  ${hit ? '✓' : '✗'} required / ${r.file} :: ${r.desc}`);
  if (!hit) failed++;
}

for (const f of rule.forbidden || []) {
  const src = readSrc(f.file);
  if (src == null) {
    console.log(`  ✗ 文件不存在: ${f.file}`);
    failed++;
    continue;
  }
  let hit = false;
  try {
    hit = new RegExp(f.pattern, 'm').test(src);
  } catch {
    // 复杂正则（含 [\s\S] 复合）退化处理：按首个字面片段粗查，并提示人工确认
    const literal = f.pattern.split(/[\\()[\]{}|*+?^$]/)[0].trim();
    hit = literal.length > 3 ? src.includes(literal) : false;
    console.log(`  · forbidden / ${f.file} :: 使用回退匹配（${literal}），建议人工复核`);
  }
  console.log(`  ${hit ? '✗' : '✓'} forbidden / ${f.file} :: ${f.desc}`);
  if (hit) failed++;
}

if (failed) {
  console.log(`[symbols] FAIL — ${failed} 项不符`);
  process.exit(1);
}
console.log('[symbols] PASS');
process.exit(0);
