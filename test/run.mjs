#!/usr/bin/env node
/**
 * test/run.mjs — T1 离线断言统一 runner
 *
 * 用法：
 *   node test/run.mjs                          跑全部用例（active 阻断项失败即 exit 1）
 *   node test/run.mjs T1-chunk F3              按 id 或 area 过滤
 *   node test/run.mjs --active-only            只跑 active，跳过 legacy
 *   node test/run.mjs --json                   输出机器可读结果（供 gate 落证据）
 *   node test/run.mjs --allow-service-skip     允许「真实服务不可用」跳过（默认不允许）
 *   node test/run.mjs --update-asserts         把实测断言数回写 manifest（仅确认变更合理时使用）
 *
 * ── 门禁契约（2026-12-30 加固，第三方审查 P0-1/P0-2/P0-3 整改）──
 *
 * 1) 断言数冻结
 *    用例必须输出 `TOTAL=n`，且 n 必须等于 manifest 声明的 `asserts`。
 *    缺 TOTAL、或数值不一致，一律判 FAIL —— 删断言必须显式改 manifest，不允许无感漂移。
 *
 * 2) 真实服务三态
 *    用例输出 `SERVICE_STATE=online|unreachable|timeout`，非 online 时以 exit 3 退出并输出
 *    `SKIPPED=n`。默认「跳过即阻断」；传 --allow-service-skip 才放行，且 SKIPPED 计数
 *    仍进入结论行（跳过永远可见，不再静默判绿）。
 *
 * 3) 已知缺陷双向记账
 *    manifest 用例的 `deviationScope` 指向 test/known-deviations.json 的 scope。
 *    用例必须输出 `DEVIATIONS=n` 且等于该 scope 的条目数 —— 清单里的条目不允许「登记了但没人测」。
 *    缺陷仍复现：门禁可通过（用例内部输出 DEVIATION 明细）；
 *    缺陷已消失：用例内部必须 FAIL（提示移除条目）。
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const activeOnly = args.includes('--active-only');
const allowServiceSkip = args.includes('--allow-service-skip');
const updateAsserts = args.includes('--update-asserts');
const filters = args.filter((a) => !a.startsWith('--'));

/**
 * --manifest=<path> / --deviations=<path>：仅供「门禁自证」使用（故障注入用隔离副本，
 * 不触碰仓库内清单）。日常门禁不传，走仓库默认路径。
 */
const readArg = (name) => {
  const hit = args.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : null;
};
const manifestArg = readArg('--manifest');
const deviationsArg = readArg('--deviations');

const manifestPath = manifestArg ? path.resolve(manifestArg) : path.join(ROOT, 'test', 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error(`[runner] manifest 缺失: ${manifestPath}`);
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

/** 结构化已知缺陷清单：缺失即视为门禁基础设施损坏（不允许「读不到清单就当没有缺陷」）。 */
const devPath = deviationsArg ? path.resolve(deviationsArg) : path.join(ROOT, 'test', 'known-deviations.json');
if (!existsSync(devPath)) {
  console.error(`[runner] known-deviations.json 缺失: ${devPath}（缺陷双向门禁无法执行）`);
  process.exit(2);
}
let deviations = { entries: [] };
try {
  deviations = JSON.parse(readFileSync(devPath, 'utf8'));
} catch (err) {
  console.error(`[runner] known-deviations.json 解析失败: ${err && err.message}`);
  process.exit(2);
}
const devByScope = new Map();
for (const e of deviations.entries || []) {
  if (!devByScope.has(e.scope)) devByScope.set(e.scope, []);
  devByScope.get(e.scope).push(e);
}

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
const globalProblems = [];
const startedAt = Date.now();

for (const c of selected) {
  // c.file 为相对仓库根路径；隔离副本清单可用绝对路径覆盖（故障注入场景）。
  const abs = path.isAbsolute(c.file) ? c.file : path.join(ROOT, c.file);
  if (!existsSync(abs)) {
    results.push({
      id: c.id,
      status: 'missing',
      ms: 0,
      asserts: null,
      declared: c.asserts ?? null,
      problems: ['用例文件不存在'],
      area: c.area,
      kind: c.status,
    });
    if (!jsonMode) console.log(`MISS  ${c.id}  (${c.file} 不存在)`);
    continue;
  }

  const t0 = Date.now();
  const r = spawnSync(process.execPath, [abs], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 32 * 1024 * 1024,
    // 把当前生效的清单路径下发给用例：用例侧读 process.env.VSTF_KNOWN_DEVIATIONS。
    // 否则 --deviations 只约束 runner 自身校验，用例仍读仓库默认清单，注入不可见。
    env: { ...process.env, NODE_OPTIONS: '', VSTF_KNOWN_DEVIATIONS: devPath },
  });
  const ms = Date.now() - t0;
  const out = `${r.stdout || ''}${r.stderr || ''}`;

  const exitCode = r.status;
  const totalM = out.match(/TOTAL=(\d+)/);
  const skipM = out.match(/SKIPPED=(\d+)/);
  const devM = out.match(/DEVIATIONS=(\d+)/);
  const stateM = out.match(/SERVICE_STATE=(\w+)/);

  const actual = totalM ? Number(totalM[1]) : null;
  const declared = typeof c.asserts === 'number' ? c.asserts : null;
  const skippedAsserts = skipM ? Number(skipM[1]) : 0;
  const serviceState = stateM ? stateM[1] : null;
  const reportedDeviations = devM ? Number(devM[1]) : null;

  let status;
  if (exitCode === 3) status = 'skip';
  else if (exitCode === 0) status = 'pass';
  else status = 'fail';

  const problems = [];

  if (status === 'skip') {
    problems.push(`service-${serviceState || 'unknown'}：${skippedAsserts} 条断言未执行`);
    if (!allowServiceSkip) problems.push('跳过未经授权（默认阻断；确属预期请显式传 --allow-service-skip）');
  } else if (status === 'pass') {
    // 只有「用例本身通过」时才做冻结校验，避免把失败用例的真实报错淹没在漂移提示里。
    if (actual === null) problems.push('未输出 TOTAL（断言数不可核验）');
    else if (declared === null) problems.push('manifest 未冻结断言数（asserts 为 null）');
    else if (actual !== declared) problems.push(`断言数漂移：manifest=${declared} 实测=${actual}`);
  }

  // 已知缺陷双向记账：清单条目必须被用例真实探测
  if (c.deviationScope) {
    const expected = (devByScope.get(c.deviationScope) || []).length;
    if (expected > 0 && reportedDeviations !== expected) {
      problems.push(
        `缺陷记账不符：清单 scope=${c.deviationScope} 有 ${expected} 条，用例报告 ${
          reportedDeviations === null ? '未输出 DEVIATIONS' : reportedDeviations
        }`
      );
    }
  }

  const blocking =
    c.status === 'active' &&
    (status === 'fail' ||
      status === 'missing' ||
      (status === 'skip' && !allowServiceSkip) ||
      (status === 'pass' && problems.length > 0));

  const row = {
    id: c.id,
    status,
    blocking,
    ms,
    asserts: actual,
    declared,
    skipped: skippedAsserts,
    serviceState,
    deviations: reportedDeviations,
    deviationScope: c.deviationScope || null,
    problems,
    area: c.area,
    kind: c.status,
  };
  results.push(row);

  if (!jsonMode) {
    const flag = status === 'pass' ? 'PASS' : status === 'skip' ? 'SKIP' : 'FAIL';
    const tail =
      actual != null ? `${actual} 断言${declared != null ? `/${declared}` : ''}` : declared != null ? `--/${declared}` : 'ok';
    console.log(`${flag}  ${c.id.padEnd(24)} ${String(ms).padStart(6)}ms  ${tail.padEnd(16)} ${c.area}`);
    // 已知缺陷记账必须进入门禁日志：用例 PASS 也不许把「仍在复现的缺陷」藏起来。
    // 只回显 DEVIATION 明细行，不回显整份用例输出，避免日志噪音。
    for (const line of out.split('\n').filter((l) => l.startsWith('DEVIATION |'))) console.log(`  · ${line}`);
    if (status === 'skip') {
      console.log(`  · 跳过原因：service=${serviceState}  未执行断言=${skippedAsserts}${allowServiceSkip ? '（已授权放行）' : '（阻断）'}`);
    }
    for (const p of problems) console.log(`  · 门禁问题：${p}`);
    if (status === 'fail') {
      const lines = out.trimEnd().split('\n');
      const shown = lines.slice(-20).join('\n');
      console.log('  --- 失败尾部 ---');
      console.log(shown.replace(/^/gm, '  '));
      console.log('  --- end ---');
    }
  }
}

// 全局：清单里存在 scope，但没有任何用例绑定它 → 漏检。
// 只在正式门禁（清单与 manifest 均为仓库默认）时检查：门禁自证会用只含单个用例的隔离清单，
// 此时「其他 scope 未绑���」是预期的，不应算作门禁问题。
if (!manifestArg && !deviationsArg) {
  const boundScopes = new Set(manifest.cases.filter((c) => c.deviationScope).map((c) => c.deviationScope));
  for (const [scope, list] of devByScope.entries()) {
    if (list.length > 0 && !boundScopes.has(scope)) {
      globalProblems.push(`已知缺陷清单 scope=${scope}（${list.length} 条）无任何用例绑定 → 条目漏检`);
    }
  }
}

const blockingRows = results.filter((r) => r.blocking);
const skippedRows = results.filter((r) => r.status === 'skip');
const passRows = results.filter((r) => r.status === 'pass');
const failRows = results.filter((r) => r.status !== 'pass' && r.status !== 'skip');
const totalAsserts = results.reduce((n, r) => n + (r.asserts || 0), 0);
const totalDeclared = results.reduce((n, r) => n + (r.declared || 0), 0);
const totalSkipped = results.reduce((n, r) => n + (r.skipped || 0), 0);

if (updateAsserts) {
  let changed = 0;
  for (const r of results) {
    const c = manifest.cases.find((x) => x.id === r.id);
    if (!c || r.asserts == null) continue;
    if (c.asserts !== r.asserts) {
      console.log(`[update-asserts] ${r.id}: ${c.asserts} -> ${r.asserts}`);
      c.asserts = r.asserts;
      changed += 1;
    }
  }
  if (changed > 0) {
    manifest.updated_at = new Date().toISOString();
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[update-asserts] 已回写 ${changed} 条到 ${manifestPath}`);
  } else {
    console.log('[update-asserts] 无需变更');
  }
}

if (jsonMode) {
  console.log(
    JSON.stringify(
      {
        ts: new Date().toISOString(),
        total_ms: Date.now() - startedAt,
        results,
        global_problems: globalProblems,
        summary: {
          total: results.length,
          pass: passRows.length,
          fail: failRows.length,
          skip: skippedRows.length,
          blocking: blockingRows.length,
          asserts: totalAsserts,
          asserts_declared: totalDeclared,
          skipped_asserts: totalSkipped,
          allow_service_skip: allowServiceSkip,
        },
      },
      null,
      2
    )
  );
} else {
  console.log('\n' + '='.repeat(70));
  console.log(
    `用例 ${results.length} 个 | PASS ${passRows.length} | FAIL ${failRows.length} | SKIP ${skippedRows.length} | ` +
      `断言 ${totalAsserts}/${totalDeclared}` +
      (totalSkipped ? ` | 未执行断言 ${totalSkipped}` : '') +
      ` | ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );
  if (skippedRows.length) {
    console.log(
      `跳过用例（服务三态）: ${skippedRows
        .map((r) => `${r.id}[${r.serviceState || '?'}]`)
        .join(', ')}${allowServiceSkip ? '  ← 已授权放行，结论不含该用例' : '  ← 默认阻断'}`
    );
  }
  if (globalProblems.length) {
    for (const p of globalProblems) console.log(`门禁问题：${p}`);
  }
  if (blockingRows.length) {
    console.log(`阻断项: ${blockingRows.map((r) => r.id).join(', ')}`);
  }
  console.log('='.repeat(70));
}

process.exit(blockingRows.length > 0 || globalProblems.length > 0 ? 1 : 0);
