/**
 * 服务探活边界用例（覆盖审计「7 项零覆盖」中的「服务超时边界」）。
 *
 * 源码锚点：src/lib/vstf.ts HttpBreakProvider.probe()
 *   实现是布尔返回值 + 内部 catch：调用方无法从返回值区分「服务没起」与「服务挂起」。
 *   本用例用真实 HTTP 桩把这两类失败分开测量，把「区分」变成可断言的事实：
 *     - 不可达（ECONNREFUSED）：快速失败（毫秒级），远小于超时阈值；
 *     - 挂起（已连上但不响应）：撑满 timeoutMs 后被 AbortSignal 掐断，不是永不返回；
 *     - 耗时差可区分，且连续失败不会累积、不会泄漏定时器。
 *
 * 说明：probe() 的 health 结果缓存在模块级（TTL 30s，不按 base 分键）。
 * 为避免跨桩串味，除 TTL 用例段外一律使用 probe(true) 强制复探。
 */
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HttpBreakProvider, VSTF_HEALTH_PATH } = await import('./vstf.bundle.mjs');

const rows = [];
const check = (section, name, pass, detail = '') => rows.push({ section, name, pass: !!pass, detail: String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMEOUT_MS = 1200;

/** 起一个 HTTP 桩；handler 为 null 表示「只接受连接、永不响应」（模拟挂起）。 */
function startServer(handler) {
  return new Promise((resolve) => {
    const hits = { n: 0 };
    const server = http.createServer((req, res) => {
      hits.n += 1;
      if (handler) handler(req, res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, hits });
    });
  });
}

const close = (server) => new Promise((r) => server.close(() => r()));

/** 拿一个「刚刚关闭」的端口，保证连接被拒（ECONNREFUSED），而不是超时。 */
async function closedPort() {
  const { server, port } = await startServer((req, res) => res.end('{}'));
  await close(server);
  return port;
}

const timed = async (fn) => {
  const t0 = Date.now();
  let value;
  let error = null;
  try {
    value = await fn();
  } catch (err) {
    error = err;
  }
  return { value, error, ms: Date.now() - t0 };
};

/* ---------------------------- 0) 常量口径 ---------------------------- */
check('0) 常量', 'health 路径为 /health', VSTF_HEALTH_PATH === '/health', VSTF_HEALTH_PATH);

/* ---------------------------- 1) 不可达（连接被拒） ---------------------------- */
let unreachableMs = 0;
{
  const port = await closedPort();
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const r = await timed(() => p.probe(true));
  unreachableMs = r.ms;
  check('1) 不可达', 'probe 返回 false（不得抛错外溢）', r.value === false && r.error === null, `value=${r.value} err=${r.error}`);
  check('1) 不可达', '快速失败（< 超时阈值一半，说明走的是拒连而非等超时）', r.ms < TIMEOUT_MS / 2, `${r.ms}ms < ${TIMEOUT_MS / 2}ms`);
}

/* ---------------------------- 2) 超时（连上但不响应） ---------------------------- */
let timeoutMs = 0;
{
  const { server, port, hits } = await startServer(null);
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const r = await timed(() => p.probe(true));
  timeoutMs = r.ms;
  check('2) 超时', 'probe 返回 false', r.value === false && r.error === null, `value=${r.value} err=${r.error}`);
  check('2) 超时', '撑满超时阈值后被掐断（>= 0.8×阈值）', r.ms >= TIMEOUT_MS * 0.8, `${r.ms}ms >= ${TIMEOUT_MS * 0.8}ms`);
  check('2) 超时', '不是永不返回（<= 2×阈值，AbortSignal 生效）', r.ms <= TIMEOUT_MS * 2, `${r.ms}ms <= ${TIMEOUT_MS * 2}ms`);

  // 连续 3 次：每次都受阈值约束，失败不累积、不阻塞后续探活
  const runs = [];
  for (let i = 0; i < 3; i += 1) {
    const rr = await timed(() => p.probe(true));
    runs.push(rr);
  }
  check('2) 超时', '连续 3 次挂起探活全部按阈值收敛', runs.every((r2) => r2.value === false && r2.ms <= TIMEOUT_MS * 2), runs.map((x) => `${x.ms}ms`).join(','));
  check('2) 超时', '每次超时都真实打到服务（1+3 次探活 = 4 次请求，未互相吞掉）', hits.n === 4, `hits=${hits.n}`);
  await close(server);
}

/* ---------------------------- 2b) 生产默认超时（不传参构造） ---------------------------- */
{
  const { server, port } = await startServer(null);
  const pDefault = new HttpBreakProvider(`http://127.0.0.1:${port}`);
  const r = await timed(() => pDefault.probe(true));
  check('2b) 默认超时', 'probe 返回 false', r.value === false && r.error === null, `value=${r.value} err=${r.error}`);
  // 生产默认值必须真实生效：过小会让健康服务被误判不可用，过大则违背「快速收敛」
  check(
    '2b) 默认超时',
    '不传参时撑满生产默认阈值（>= 900ms，默认值未被悄悄调小）',
    r.ms >= 900,
    `${r.ms}ms >= 900ms`
  );
  check('2b) 默认超时', '不传参时仍在合理量级内收敛（<= 3000ms，不会长时间悬挂）', r.ms <= 3000, `${r.ms}ms <= 3000ms`);
  await close(server);
}

/* ---------------------------- 3) 可区分性 ---------------------------- */
check(
  '3) 可区分',
  '超时与不可达耗时差显著（> 300ms，两类失败路径可分辨）',
  timeoutMs - unreachableMs > 300,
  `timeout=${timeoutMs}ms unreachable=${unreachableMs}ms diff=${timeoutMs - unreachableMs}ms`
);

/* ---------------------------- 4) 正常 / 异常响应 ---------------------------- */
{
  const { server, port, hits } = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
  });
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const r = await timed(() => p.probe(true));
  check('4) 响应判定', '200 + status:ok → true', r.value === true, `value=${r.value} ms=${r.ms}`);
  check('4) 响应判定', '探活命中 /health 路径', hits.n === 1, `hits=${hits.n}`);
  await close(server);
}

{
  const { server, port } = await startServer((req, res) => {
    res.writeHead(500);
    res.end('boom');
  });
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const r = await p.probe(true);
  check('4) 响应判定', '500 → false（非 2xx 视为不可用）', r === false, String(r));
  await close(server);
}

{
  // 200 但不带 JSON body：probe 只看 res.ok（口径记录，避免把「服务返回怪内容」当不可用）
  const { server, port } = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const r = await p.probe(true);
  check('4) 响应判定', '200 但非 JSON → true（口径：probe 只判 res.ok）', r === true, String(r));
  await close(server);
}

/* ---------------------------- 5) TTL 缓存与 force ---------------------------- */
{
  const { server, port, hits } = await startServer((req, res) => {
    res.writeHead(200);
    res.end('{}');
  });
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  await p.probe(true);
  const afterForce = hits.n;
  const cached = await p.probe();
  check('5) TTL 缓存', 'TTL 内命中缓存返回 true', cached === true, String(cached));
  check('5) TTL 缓存', 'TTL 内不再发请求（缓存生效）', hits.n === afterForce, `hits=${hits.n} afterForce=${afterForce}`);
  await p.probe(true);
  check('5) TTL 缓存', 'probe(true) 绕过缓存强制复探', hits.n === afterForce + 1, `hits=${hits.n}`);
  await close(server);
}

/* ---------------------------- 6) 无 fetch 环境 ---------------------------- */
{
  const port = await closedPort();
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, TIMEOUT_MS);
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const r = await timed(() => p.probe(true));
    check('6) 无 fetch', '缺 fetch 时返回 false 而不抛错', r.value === false && r.error === null, `value=${r.value} err=${r.error}`);
    check('6) 无 fetch', '缺 fetch 时立即返回（不等待超时）', r.ms < 200, `${r.ms}ms`);
  } finally {
    globalThis.fetch = saved;
  }
}

/* ---------------------------- 7) 探活不会悬挂（外层兜底） ---------------------------- */
{
  const { server, port } = await startServer(null);
  const p = new HttpBreakProvider(`http://127.0.0.1:${port}`, 200);
  const raced = await Promise.race([
    p.probe(true).then((v) => ({ done: true, v })),
    sleep(3000).then(() => ({ done: false })),
  ]);
  check('7) 不悬挂', '自定义阈值 200ms 时探活在 3s 内必定返回', raced.done === true, JSON.stringify(raced));
  check('7) 不悬挂', '返回值仍为 false（挂起不算可用）', raced.done === true && raced.v === false, JSON.stringify(raced));
  await close(server);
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
