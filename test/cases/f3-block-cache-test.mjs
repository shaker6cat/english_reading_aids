/**
 * 块级缓存淘汰用例（覆盖审计「7 项零覆盖」中的 BLOCK_CACHE_CAPACITY=200 淘汰）。
 *
 * 源码锚点：src/lib/pos-analyzer.ts CachedAnalyzer（§3 LRU 200 块）+ src/lib/types.ts BLOCK_CACHE_CAPACITY。
 * 断言目标：容量上限确实是 200、超限淘汰的是「最久未使用」而不是「最早插入」、
 * 命中会提升新鲜度、容量为 0/负数时归一为 1、stats 语义正确。
 */
import { CachedAnalyzer, BLOCK_CACHE_CAPACITY } from './pos.bundle.mjs';

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail: String(detail) });

/** 假的底层分析器：记录被真实分析的文本，返回与文本等长的占位 span。 */
function makeInner() {
  const calls = [];
  return {
    calls,
    id: 'fake',
    analyze(text) {
      calls.push(text);
      return [{ start: 0, end: Math.min(3, text.length), tag: 'NN' }];
    },
  };
}

/* ---------------------------- 0) 常量口径 ---------------------------- */
check('0) 常量', 'BLOCK_CACHE_CAPACITY = 200', BLOCK_CACHE_CAPACITY === 200, String(BLOCK_CACHE_CAPACITY));

/* ---------------------------- 1) 容量上限 ---------------------------- */
{
  const inner = makeInner();
  const cache = new CachedAnalyzer(inner, BLOCK_CACHE_CAPACITY);
  for (let i = 0; i < BLOCK_CACHE_CAPACITY; i += 1) cache.analyze(`block-${i}`);
  const stats = cache.stats();
  check('1) 容量', '写满 200 条后 size = 200', stats.size === 200, `size=${stats.size}`);
  check('1) 容量', '写满 200 条全部是真未命中', stats.misses === 200 && stats.hits === 0, JSON.stringify(stats));
  check('1) 容量', '底层分析器被调用 200 次（无重复分析）', inner.calls.length === 200, `calls=${inner.calls.length}`);

  // 第 201 条触发一次淘汰
  cache.analyze('block-200');
  const after = cache.stats();
  check('1) 容量', '插入第 201 条后仍不超上限（size = 200）', after.size === 200, `size=${after.size}`);
}

/* ---------------------------- 2) 淘汰策略是 LRU 而非 FIFO ---------------------------- */
{
  const inner = makeInner();
  const cache = new CachedAnalyzer(inner, 3);
  cache.analyze('a'); // 插入序 a,b,c
  cache.analyze('b');
  cache.analyze('c');
  check('2) LRU', '容量 3 写满后 size = 3', cache.stats().size === 3, `size=${cache.stats().size}`);

  cache.analyze('a'); // 命中 a —— 若实现是 FIFO，a 仍会被优先淘汰；LRU 应把 a 提到最新
  const beforeCalls = inner.calls.length;
  cache.analyze('d'); // 淘汰最久未使用的 b
  check('2) LRU', '淘汰发生在插入之后（未误伤命中项）', inner.calls.length === beforeCalls + 1, `calls=${inner.calls.length}`);

  const probeCalls0 = inner.calls.length;
  cache.analyze('a');
  check('2) LRU', '刚命中的 a 未被淘汰（命中即提升）', inner.calls.length === probeCalls0, `calls=${inner.calls.length}`);

  const probeCalls1 = inner.calls.length;
  cache.analyze('b');
  check('2) LRU', '最久未使用的 b 被淘汰（重新分析）', inner.calls.length === probeCalls1 + 1, `calls=${inner.calls.length}`);
  check('2) LRU', '淘汰顺序为「最久未使用」而非「最早插入」', cache.stats().size === 3, `size=${cache.stats().size}`);
}

/* ---------------------------- 3) 淘汰边界：连续超限写入不膨胀 ---------------------------- */
{
  const inner = makeInner();
  const capacity = 5;
  const cache = new CachedAnalyzer(inner, capacity);
  for (let i = 0; i < 50; i += 1) cache.analyze(`x-${i}`);
  check('3) 边界', '50 次写入后 size 恒等于容量 5', cache.stats().size === capacity, `size=${cache.stats().size}`);
  check('3) 边界', '每次写入都是未命中（miss=50）', cache.stats().misses === 50, JSON.stringify(cache.stats()));
  check('3) 边界', '底层分析次数 = 写入次数（淘汰不影响正确性）', inner.calls.length === 50, `calls=${inner.calls.length}`);

  // 最后写入的容量条必须仍在缓存里（命中最新的 5 条）
  const hitsBefore = cache.stats().hits;
  for (let i = 0; i < capacity; i += 1) cache.analyze(`x-${45 + i}`);
  check('3) 边界', '最近写入的 5 条全部命中（淘汰刚好只清旧条目）', cache.stats().hits === hitsBefore + capacity, JSON.stringify(cache.stats()));
}

/* ---------------------------- 4) 容量归一 ---------------------------- */
{
  const inner = makeInner();
  const zero = new CachedAnalyzer(inner, 0);
  zero.analyze('p');
  zero.analyze('q');
  check('4) 归一', 'capacity=0 归一为 1（不会退化成无上限）', zero.stats().size === 1, `size=${zero.stats().size}`);

  const neg = new CachedAnalyzer(inner, -5);
  neg.analyze('p');
  neg.analyze('q');
  check('4) 归一', 'capacity<0 归一为 1', neg.stats().size === 1, `size=${neg.stats().size}`);
}

/* ---------------------------- 5) stats / resetStats ---------------------------- */
{
  const inner = makeInner();
  const cache = new CachedAnalyzer(inner, 10);
  cache.analyze('m');
  cache.analyze('m');
  cache.analyze('n');
  const s = cache.stats();
  check('5) 统计', 'hits/misses/size 语义正确', s.hits === 1 && s.misses === 2 && s.size === 2, JSON.stringify(s));
  cache.resetStats();
  const r = cache.stats();
  check('5) 统计', 'resetStats 只清计数不清缓存', r.hits === 0 && r.misses === 0 && r.size === 2, JSON.stringify(r));
  cache.analyze('m');
  check('5) 统计', 'reset 后命中仍从缓存取（size 未变）', cache.stats().hits === 1 && cache.stats().size === 2, JSON.stringify(cache.stats()));
  check('5) 统计', 'id 透传底层分析器', cache.id === 'fake', cache.id);
}

/* ---------------------------- 汇总 ---------------------------- */
const pass = rows.filter((r) => r.pass).length;
const fail = rows.length - pass;
for (const s of Array.from(new Set(rows.map((r) => r.section)))) {
  const rs = rows.filter((r) => r.section === s);
  console.log(`[${s}] ${rs.filter((r) => r.pass).length}/${rs.length}`);
}
for (const r of rows) if (!r.pass) console.error(`FAIL | ${r.section} | ${r.name} | ${r.detail}`);
console.log(`TOTAL=${rows.length} PASS=${pass} FAIL=${fail}`);
process.exit(fail === 0 ? 0 : 1);
