---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_473c311203f711f2b7a2525400f8a581
    ReservedCode1: 6t3lddmbFxvlGvrfFMJeEIM3yXKnQwYA7blv3H9TFxwtm3yGRKbMeMla+o56PwG8kvHuU7WBgIBh8eeKEXVQ0Aan+J5oO5FVMj07rSlJOTficDCTNHMaEfOLLTuhITd+GgM9n3PMpZl5LfFYCjlAo4kRHizK15LNi+OGmNSGvG/MbD8E3TrKzZnwJ/M=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_473c311203f711f2b7a2525400f8a581
    ReservedCode2: 6t3lddmbFxvlGvrfFMJeEIM3yXKnQwYA7blv3H9TFxwtm3yGRKbMeMla+o56PwG8kvHuU7WBgIBh8eeKEXVQ0Aan+J5oO5FVMj07rSlJOTficDCTNHMaEfOLLTuhITd+GgM9n3PMpZl5LfFYCjlAo4kRHizK15LNi+OGmNSGvG/MbD8E3TrKzZnwJ/M=
---

# english_reading 测试体系加固实施报告

- 日期：2026-12-30
- 仓库：`/Users/diessen/Documents/fire_service_certification_exam/english_reading`
- 基线 HEAD：`86016d5`
- 改动范围：`test/`、`scripts/`（`git diff --stat src/` 为空，业务实现零改动）
- 门禁结论：`./scripts/gate.sh full` → **GATE full PASS**（18 用例 / PASS 18 / FAIL 0 / SKIP 0 / 断言 878 / 24.2s）
- Node 运行时：`v26.15.1 @ /opt/homebrew/bin/node`（门禁脚本内已前置并校验）

---

## 一、结论速览

| 目标 | 状态 | 一句话说明 |
|---|---|---|
| 1. 断言数冻结 | 已落地 | 缺 `TOTAL` 或与 manifest 不符一律 FAIL；3 个统计盲区用例补齐，86 条断言进入统计 |
| 2. 真实服务三态门禁 | 已落地 | online / unreachable / timeout 三态可区分；跳过以 exit 3 阻断，需 `--allow-service-skip` 显式授权 |
| 3. 缺陷双向门禁 | 已落地 | 清单外置为 `test/known-deviations.json`；仍复现→记账通过，已消失→FAIL 要求移除条目 |
| 4. 块长口径 | 已落地 | 废止 15% 比例容忍，改逐行硬口径 + 逐行登记；并修复该断言原为**恒真伪断言**的实现缺陷 |
| 5. active-leaf-change 用例 | 已落地 | 新增 `T1-view-events`（25 断言），覆盖注册/触发/清理/退化四条路径 |
| 故障注入自证 | 9/9 全部按预期 FAIL | 每道新门禁均被人为破坏并观测到阻断 |
| 源码零改动 | 已核验 | `git diff src/` 为空，规则引擎切分算法未触碰 |

规则引擎缺陷（硬断点漏断、块长超限）本轮**未修**，全部纳入结构化清单记账，门禁不因其转红，但记账明细强制输出。

---

## 二、改动清单

### 新增文件

| 文件 | 作用 |
|---|---|
| `test/known-deviations.json` | 结构化已知缺陷清单（3 条），双向门禁唯一真源 |
| `test/cases/main-view-events-test.mjs` | `active-leaf-change` 事件用例（25 断言） |

### 修改文件

| 文件 | 关键改动 |
|---|---|
| `test/run.mjs` | 重写门禁判定：断言数冻结校验、exit 3 跳过语义、缺陷记账校验、`--manifest=`/`--deviations=`/`--allow-service-skip`/`--update-asserts` |
| `test/manifest.json` | `asserts` 全部冻结为实测值（749 → 878）；新增 `deviationScope` 绑定；登记 `T1-view-events` |
| `test/cases/f3-snap-test.mjs` | 修复 `totalLines` 未累加 + `plan.lines[k].text` 不存在导致的两处恒真；块长改逐行硬口径 + 双向记账 |
| `test/cases/f3-break-snapshot-test.mjs` | 硬编码 `KNOWN_DEVIATIONS` 改为读清单；双向门禁；修复 `deviants` 恒真断言 |
| `test/cases/f3-service-test.mjs` | 真实服务段改三态探测；非 online 计 `SKIPPED` 并以 exit 3 退出 |
| `test/cases/dom-smoke.mjs` | 断言计数 + `TOTAL` 输出（原 19 条断言在统计外） |
| `test/cases/features-smoke.mjs` | 同上（原 67 条断言在统计外） |
| `test/cases/integration-smoke.mjs` | 同上（原靠 manifest 声明占位，现由实测 `TOTAL` 确认） |
| `test/build-bundles.mjs` | obsidian stub 补齐 `addStatusBarItem` / `addRibbonIcon` / `register` / `unload` |
| `scripts/gate.sh` | 固定 node 来源（`/opt/homebrew/bin`）并校验；T1 阶段打印运行时；结论行说明门禁来源 |

---

## 三、五项目标逐项落地

### 3.1 断言数冻结

**机制**（`test/run.mjs`）：

1. 用例必须输出 `TOTAL=n`；缺失即判 FAIL（"断言数不可核验"）。
2. `n` 必须等于 `manifest.cases[].asserts`；不一致即 FAIL（"断言数漂移：manifest=X 实测=Y"）。
3. `asserts` 为 `null` 视为未冻结，同样 FAIL。
4. 仅在用例本身通过（exit 0）时做冻结校验，避免真实报错被漂移提示淹没。

**统计盲区补齐**：原 3 个用例不输出 `TOTAL`，其中 `dom-smoke`(19)、`features-smoke`(67) 因 `manifest.asserts` 也是 `null`，断言数完全落在统计外（`integration-smoke` 46 条靠声明值占位、无法核验真伪）。三者现已输出 `TOTAL`，共 132 条断言进入统计并冻结。

**效果**：删除任意一条断言都会立刻暴露为漂移，必须同步改 `manifest.json` 才放行——「删断言无感」不再成立。

### 3.2 真实服务三态门禁

**原缺陷**：`f3-service-test.mjs` 第 7 段为

```js
if (!ready) { console.log('[INFO] 本地 spaCy 服务未启动，跳过真实链路检查'); }
```

服务不可达时只打印一行 INFO，不产生任何断言、不影响退出码——**删掉 spaCy 服务门禁照样全绿**。

**现机制**：

| 状态 | 判定方式 | 用例行为 |
|---|---|---|
| `online` | `GET /health` 返回 2xx 且 `body.status==='ok'` | 执行 6 条真实链路断言 |
| `unreachable` | 连接被拒（`ECONNREFUSED`）/ 非 2xx / 非 ok | 输出 `SERVICE_STATE=unreachable`、`SKIPPED=6`，exit 3 |
| `timeout` | `AbortSignal.timeout(1500)` 触发（`TimeoutError`/`AbortError`/`ETIMEDOUT`） | 同上，状态记为 `timeout` |

探测**不复用** `HttpBreakProvider.probe()`——它 `catch` 掉一切异常返回布尔，无法区分「连不上」与「连上了但超时」。用例侧独立探测以保证三态可分。

**runner 裁决**：exit 3 → 状态 `skip`；默认视为阻断（门禁 FAIL）；传 `--allow-service-skip` 才放行，且结论行始终打印 `SKIP` 与「未执行断言 N」。

### 3.3 缺陷双向门禁

清单外置为 `test/known-deviations.json`，字段含 `id / scope / defect / text / detail / expect / probe / probeArg`。

| 情形 | 门禁行为 |
|---|---|
| 缺陷仍复现 | 用例 PASS，强制输出 `DEVIATION \| id=… \| state=still-broken \| observed=…` 明细 |
| 缺陷已消失 | 用例 **FAIL**，detail 指出需移除条目并补回冻结快照 |
| 清单有条目但用例未探测 | 用例 FAIL（`probe` 未识别）；runner 侧 `DEVIATIONS=n` 与清单条目数不符亦 FAIL |
| 清单 scope 无任何用例绑定 | runner 全局 FAIL（条目漏检） |

用例通过 `process.env.VSTF_KNOWN_DEVIATIONS` 读取清单路径，runner 每次下发当前生效路径——保证「清单被改动」用例能真实感知（否则 `--deviations` 只影响 runner 自身校验）。

### 3.4 块长口径

**原实现有两处叠加缺陷**，比第三方审查所述「15% 容忍」更严重：

```js
let totalLines = 0;                       // ← 循环内从未累加，恒为 0
...
const n = (plan.lines[k].text || '')      // ← plan.lines 元素只有 {from,to,level}，无 text
  .trim().split(/\s+/).filter(Boolean).length;   //   恒取空串 → n 恒为 0
  if (n > CH.maxWordsPerChunk) overLines += 1;
...
check(..., overLines <= Math.ceil(totalLines * 0.15), ...);   // 0 <= 0，恒真
```

即：分子恒 0、分母恒 0、断言 `0 <= 0` **恒真**。这不是「宽松」，是**完全失效**。

**现口径**：改为按 `[from,to)` 切片逐行计数，并逐行输出明细；断言改为三条硬口径——

1. 每一条超 max 的行必须逐行登记在清单 `F3-SNAP-OVERFLOW.observedRows` 内（未登记＝缺陷扩大 → FAIL）；
2. 登记行必须仍能复现（已消失 → FAIL，要求移除条目）；
3. 清单条目存在时实测不得为 0（条目不得空转）。

实测 16 句语料 72 行中 4 行超 max，已逐行登记：

```
S1#4  = 7 词  "from rural households was far more reliable"
S5#1  = 8 词  "Students whose parents attended the meeting were asked"
S7#3  = 7 词  "about his previous employer made him uncomfortable."
S15#6 = 7 词  "because the budget had already been approved."
```

比例 4/72 = 5.56%，与原审查独立复算一致。

### 3.5 active-leaf-change 用例

`src/main.ts:1279` 是全插件**唯一**的 `workspace.on` 订阅，此前零覆盖。

新增 `T1-view-events`（25 断言，5 个 section）：

| Section | 断言内容 |
|---|---|
| 1) 注册路径 (4) | `ws.on` 恰调用一次；事件名 = `active-leaf-change`；回调为函数；清理回调已登记到 `plugin.register` |
| 2) 触发路径 (7) | 编辑视图→按钮禁用（`aria-disabled=true`+`is-disabled`）；阅读视图→解禁；会话开启→`is-active`+`aria-pressed=true`+文案 `F3 开`；title 含「已开启」；状态栏含引擎标注；会话关闭→回落 `F3` |
| 3) 补渲染联动 (5) | 阅读视图+有笔记→`renderNote(当前笔记)`；会话关闭仍调用（会话判定下沉到 `renderNote`）；切换笔记→收到新路径；编辑视图→不调用；无激活笔记→不调用不抛错 |
| 4) 清理路径 (4) | `unload` 后 `offref` 恰调用一次；入参 === `ws.on` 返回值；**接收者未被解构剥离**（`this` 仍指向 workspace，E6 回归）；清理队列已清空 |
| 5) 退化路径 (5) | 缺 `offref`→不注册 `on`、不抛错、其余装配正常；缺 `ws.on`→不抛错、无清理残留 |

**为让清理路径可观测，必须补 stub 宿主语义**：原 stub 无 `register()`，插件里 `this.register(() => ws.offref?.(ref))` 会抛 `TypeError` 并被 `catch` 吞掉——`offref` 永远不被调用，而用例若只看 DOM 还原会「假绿」。现 stub 补齐 `register(cb)` 与 `unload()`（先 `onunload()`，再 LIFO 执行清理回调），与真实 Obsidian 一致。

---

## 四、故障注入自证

全部使用隔离副本（`--manifest=` / `--deviations=` 指向 `temp/inject/`），**未改动仓库内任何文件**。

| 编号 | 注入内容 | 期望 | 实测 |
|---|---|---|---|
| S1 | manifest 声明 `asserts=99`，实测 34 | 漂移 FAIL | ✅ `门禁问题：断言数漂移：manifest=99 实测=34`，exit 1 |
| S2 | 用例删掉 `TOTAL` 输出 | 缺 TOTAL FAIL | ✅ `门禁问题：未输出 TOTAL（断言数不可核验）`，exit 1 |
| S3 | 服务端口改 8799（无人监听） | SKIP + 阻断 | ✅ `SKIP  service=unreachable 未执行断言=6（阻断）`，exit 1 |
| S3b | 同上 + `--allow-service-skip` | 放行但 SKIP 可见 | ✅ exit 0，结论行仍打印 `SKIP` 与未执行断言 6 |
| S4 | 端口 8798（只监听不响应） | 识别为 timeout 并阻断 | ✅ `SKIP  service=timeout 未执行断言=6（阻断）`，exit 1 |
| S5a | 清空清单 `observedRows` | 记账不符 FAIL | ✅ `未登记=S1#4… S5#1… S7#3… S15#6…`，exit 1 |
| S5b | 模拟缺陷已修复（max 放宽至 12，超限归零） | 条目失效须阻断 | ✅ `清单登记的每条超限行仍能在实测中复现 … 已消失待移除=S1#4,S5#1,S7#3,S15#6`；`已知缺陷条目存在时实测必须仍有超限行 … 应删除 F3-SNAP-OVERFLOW`，exit 1 |
| S6 | 清单删掉最后一条登记 | 缺陷扩大 FAIL | ✅ `未登记=S15#6(7词:"because the budget had already been approved.")`，exit 1 |
| S7 | bundle 移除 `ws.on("active-leaf-change", …)` | 事件用例 FAIL | ✅ `FAIL T1-view-events`，exit 1 |

**结论**：9 项注入全部按预期阻断，无一项「注入了却仍判绿」。三态与双向记账的四条分支（online / unreachable / timeout / 授权放行）均已各自触发过一次。

---

## 五、门禁最终实测数据

`./scripts/gate.sh full`，日志 `temp/gate/full-20261230-101644.log`：

| T0 | 结果 |
|---|---|
| T0-1 typecheck | 通过 |
| T0-2 试构建 | 371744 字节 |
| T0-3 external 边界 / 无 CodeMirror | 通过 |

| T1 用例 | 断言（实测/冻结） | 门禁 |
|---|---|---|
| T1-service | 34 / 34 | PASS |
| T1-mutex | 61 / 61 | PASS |
| T1-bionic | 25 / 25 | PASS |
| T1-pos | 46 / 46 | PASS |
| T1-beeline | 42 / 42 | PASS |
| T1-settings | 6 / 6 | PASS |
| T1-cache | 21 / 21 | PASS |
| T1-chunk | 26 / 26 | PASS |
| T1-integration | 31 / 31 | PASS |
| T1-overlay | 94 / 94 | PASS |
| T1-integration-smoke | 46 / 46 | PASS |
| T1-dom-smoke | 19 / 19 | PASS |
| T1-features-smoke | 67 / 67 | PASS |
| T1-break-snapshot | 276 / 276 | PASS |
| T1-snap | 34 / 34 | PASS |
| T1-f5-cjk | 12 / 12 | PASS |
| T1-f3-level | 13 / 13 | PASS |
| **T1-view-events**（新增） | 25 / 25 | PASS |
| **合计** | **878 / 878** | **PASS 18 / FAIL 0 / SKIP 0** |

对照加固前：manifest 声明 749、实测 763（含 14 条未入库漂移；另有 86 条断言因无 `TOTAL` 完全在统计外）。现全部用例断言进入统计并逐条冻结，漂移 0。

---

## 六、本轮新发现（既有审查未覆盖）

### 6.1 `f3-snap` 块长断言是恒真伪断言，而非「容忍 15%」

`totalLines` 从未累加（分母恒 0）、`plan.lines[k].text` 不存在（分子恒 0），断言 `0 <= 0` 恒真。第三方审查按「代码字面」判定为「容忍 15%」，实际比该判定更严重：**任何块长劣化都不会被这条断言发现**。已修复。

### 6.2 `f3-break-snapshot` 的「缺陷样本不得进入快照」也是恒真伪断言

```js
const deviants = SNAPSHOT.filter((r) => KNOWN_DEVIATIONS.includes(r.id));  // 对象数组 .includes(字符串) → 恒 false
```

`KNOWN_DEVIATIONS` 是对象数组，`includes(r.id)` 按引用比较恒 `false` → `deviants.length===0` 恒真。已改为 `some((d) => d.id === r.id)`。

### 6.3 原清单 A1 / V1 的描述本身不可验证

按字面实现原判定时发现两处与实测不符：

| 条目 | 原描述 | 实测（2026-12-30） |
|---|---|---|
| A1 | 「for 的 marker 被误判为 coordinator」 | marker 实际为 **`prep`**（介词分类已正确），该机制**已不存在** |
| V1 | 「第 2 行达 11~12 词」 | 第 2 行实际 **7 词**（超 max=6 成立，但词数被夸大） |

原判定用「存在任一 `coordinator` 断点」作 A1 的代理指标，与缺陷本质无关，会产生**假复现**（改对了也判"仍复现"）。

已按实测重新登记：

- **A1** 真实残留缺陷＝**动介搭配被拆**：`the guide who had been waiting / for us smiled.`，`waiting` 与 `for us` 被拆到两行，末行仅 3 词。probe 改为 `prep-phrase-split`（断点起首词为指定介词，且前一行末词是其支配动词 `-ing` 形式）。
- **V1** 保留 `line-over-max` probe，但词数按实测更正：`The letter written`（3 词残行，被动分词短语被拆）+ 第 2 行 7 词超 max。

**教训**：缺陷清单若用「粗代理指标」判定，会同时产生假复现与假修复，双向门禁必须配可观测的精确 probe。

### 6.4 stub 缺 `register()` 使事件清理路径长期「假绿」

原 `test/build-bundles.mjs` 的 obsidian stub 未实现 `Plugin.register()`。插件里 `this.register(() => ws.offref?.(ref))` → `TypeError` → 被 `try/catch` 吞掉，`ref` 永不被 `offref` 回收，但既有用例（只看 DOM 还原）无法察觉。已补齐 `register`/`unload`。

同时注意：`src/main.ts` 的 `registerViewEvents()` 用 `try/catch` 包裹整个装配段，**任何**宿主 API 差异都会被静默降级为「点击时现算」。该降级策略本身是合理的，但它也是清理泄漏被长期掩盖的原因——本轮通过补齐 stub 语义消除测试侧盲区，未改业务实现。

---

## 七、规则引擎缺陷记账现状（本轮不修，押后处理）

清单 `test/known-deviations.json` 共 3 条，门禁因其存在而**不转红**，但每次门禁强制打印明细：

```
DEVIATION | id=A1 | scope=f3-break-snapshot | state=still-broken | observed=break@"for"@97 after "waiting"
DEVIATION | id=V1 | scope=f3-break-snapshot | state=still-broken | observed=1行超max(7)
DEVIATION | id=F3-SNAP-OVERFLOW | scope=f3-snap | state=still-broken | observed=4/72行 | rows=S1#4=7词,S5#1=8词,S7#3=7词,S15#6=7词
```

| 条目 | 缺陷本质 | 期望（修复后须删除条目并更新快照） |
|---|---|---|
| A1 | 动介搭配被拆（短语完整性缺失） | `waiting for` 不得被断点拆开 |
| V1 | 被动分词短语被拆 + 单行 7 词超 max | 吸附不得让任一行超 max；分词短语内部不断开 |
| F3-SNAP-OVERFLOW | 16 句语料 4 行超 max（同根因） | 规则引擎规划结果零超 max 行 |

共同根因：断点候选只要求「语法标记起点」，吸附阶段无块长硬约束、无短语完整性保护。属规则引擎切分算法，按既定策略最后处理。

**记账安全性**：一旦算法修好，上述条目会立即触发「已消失待移除」FAIL，不会出现「修好了清单还留着、门禁继续假装有缺陷」的静默；反之缺陷扩大（新增未登记超限行）也会立刻 FAIL。

---

## 八、遗留与风险

1. **清单条目的 probe 精度依赖人工设计**。本轮已把 A1 从粗代理改为精确 probe，但新增条目仍可能重蹈覆辙——建议每个条目必须附「可被算法直接验证的判定条件」，不接受「出现某类 marker 即算复现」这类代理。
2. **`--allow-service-skip` 是一把可绕过三态门禁的钥匙**。设计上限定为「本地无服务调试」，CI / 交付判定不得使用；若后续接入 CI，建议以环境变量白名单方式禁止该参数。
3. **`--manifest=` / `--deviations=` 同理**，仅服务门禁自证。当前实现未限制调用方，若被误用于正式判定会绕过清单完整性检查（已限制「全局漏检检查」仅在默认清单时执行）。
4. **仍未覆盖**（本轮不属目标，供后续排期）：`ENGINE_REPROBE_MS=60_000` 自动重探窗口、块缓存 `BLOCK_CACHE_CAPACITY=200` 淘汰、服务慢响应/挂起边界（本轮只覆盖探活超时）、多窗格并发与竞态、`onunload` 后的 `active-leaf-change` 迟到回调、打印与 `reduced-motion`、跨重启持久化一致性、性能基线。
5. **`setChunkEngine` 不重排（真机 P3）仍未修**，其「正常切换路径」因此仍无法端到端测试，只能测降级路径。属待修项，与规则引擎同批处理。

---

## 九、维护须知

| 场景 | 必须做的事 |
|---|---|
| 增删用例内断言 | 同步改 `test/manifest.json` 的 `asserts`（或临时用 `node test/run.mjs --update-asserts` 回写并 review） |
| 修好某条已知缺陷 | 从 `test/known-deviations.json` 删除条目；若该样本要转正，补回冻结快照 |
| 发现新的产品缺陷 | 在清单新增条目，并提供**可被直接验证**的 `probe`（不接受粗代理指标），登记后跑一次门禁确认记账生效 |
| 本地无 spaCy 服务 | 门禁会 SKIP 并阻断；确认属预期后加 `--allow-service-skip`，**不得**在交付判定中使用 |
| 升级 Obsidian stub | 补齐 `register` / `unload` / 状态栏 等宿主语义，否则事件与清理路径会重新退回「假绿」 |

---

## 附：证据与产物路径

- 加固后门禁日志：`temp/gate/full-20261230-101644.log`
- 缺陷清单：`test/known-deviations.json`
- 新增用例：`test/cases/main-view-events-test.mjs`
- 故障注入隔离环境：`<会话 temp>/inject/`（`manifest-*.json`、`deviations-*.json`、`cases/*.mjs`）
- 注入执行脚本：`<会话 temp>/run-inject.sh`、`setup-inject.sh`

*（内容由AI生成，仅供参考）*
*（内容由AI生成，仅供参考）*
