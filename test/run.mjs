#!/usr/bin/env node
/**
 * test/run.mjs — T1 离线断言统一 runner
 *
 * 用法：
 *   node test/run.mjs                 跑全部用例（active 失败即 exit 1）
 *   node test/run.mjs T1-chunk F3     按 id 或 area 过滤
 *   node test/run.mjs --active-only   只跑 active，跳过 legacy
 *   node test/run.mjs --json          输出机器可读结果（供 gate 落证据）
 *
 * 约定：用例脚本以 exit code 判定（0=pass，非 0=fail），并尽力从输出解析
 *       "TOTAL=n PASS=n FAIL=n" 记录断言数；超时 180s 视为 fail。
 */

import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const activeOnly = args.includes('--active-only');
const filters = args.filter((a) => !a.startsWith('--'));

const manifestPath = path.join(ROOT, 'test', 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`[runner] manifest 缺失: ${manifestPath}`);
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const selected = manifest.cases.filter((c) => {
  if (activeOnly && c.status !== 'active') return false;
  if (!filters.length) return true;
  return filters.includes(c.id) || filters.includes(c.area);
});

if (!selected.length) {
  console.error(`[runner] 无用例匹配过滤条件: ${filters.join(', ') || '(none)'}`);
  process.exit(2);
}

const results = [];
const startedAt = Date.now();

for (const c of selected) {
  const abs = path.join(ROOT, c.file);
  if (!existsSync(abs)) {
    const row = { id: c.id, status: 'missing', ms: 0, asserts: null, note: c.file };
    results.push(row);
    if (!jsonMode) console.log(`MISS  ${c.id}  (${c.file} 不存在)`);
    continue;
  }
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [abs], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const ms = Date.now() - t0;
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const ok = r.status === 0;
  const total = out.match(/TOTAL=(\d+)/);
  const asserts = total ? Number(total[1]) : (c.asserts ?? null);
  const row = { id: c.id, status: ok ? 'pass' : 'fail', ms, asserts, area: c.area, kind: c.status };
  results.push(row);

  if (!jsonMode) {
    const flag = ok ? 'PASS' : 'FAIL';
    const tail = asserts != null ? `${asserts} asserts` : 'ok';
    console.log(`${flag}  ${c.id.padEnd(24)} ${String(ms).padStart(6)}ms  ${tail.padEnd(12)} ${c.area}`);
    if (!ok) {
      const lines = out.trimEnd().split('\n');
      const shown = lines.slice(-20).join('\n');
      console.log('  --- 失败尾部 ---');
      console.log(shown.replace(/^/gm, '  '));
      console.log('  --- end ---');
    }
  }
}

const active = selected.filter((c) => c.status === 'active');
const activeFail = results.filter((r) => {
  const c = selected.find((x) => x.id === r.id);
  return c && c.status === 'active' && r.status !== 'pass';
});
const totalAsserts = results.reduce((n, r) => n + (r.asserts || 0), 0);

if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        ts: new Date().toISOString(),
        total_ms: Date.now() - startedAt,
        results,
        summary: {
          total: results.length,
          pass: results.filter((r) => r.status === 'pass').length,
          fail: results.filter((r) => r.status !== 'pass').length,
          active: active.length,
          active_fail: activeFail.length,
          asserts: totalAsserts,
        },
      },
      null,
      2
    )
  );
} else {
  console.log('\n' + '='.repeat(62));
  console.log(
    `用例 ${results.length} 个 | PASS ${results.filter((r) => r.status === 'pass').length} | ` +
      `FAIL ${results.filter((r) => r.status !== 'pass').length} | 断言 ${totalAsserts} | ` +
      `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );
  if (activeFail.length) {
    console.log(`阻断项（active 失败）: ${activeFail.map((r) => r.id).join(', ')}`);
  }
  console.log('='.repeat(62));
}

process.exit(activeFail.length ? 1 : 0);
