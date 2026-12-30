---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_5043e24d03f411f2a542525400999e63
    ReservedCode1: F0MtuW13rC5bWDbodgUNeqbOS3fOcPy4WTHmdC4WmGsyTIajhU/brfA7uj5toNl2tm8q4+nwOiNtFl1UZEUaHggXORR1JSRDLhG6b9LORGuw1iw6WkoiCKaBMaN+2cufPghmUla0S73JxI/3Wv5AbBJXtUZGDBuc7N/OhDBNwhN5hlpiole0R27XXcU=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_5043e24d03f411f2a542525400999e63
    ReservedCode2: F0MtuW13rC5bWDbodgUNeqbOS3fOcPy4WTHmdC4WmGsyTIajhU/brfA7uj5toNl2tm8q4+nwOiNtFl1UZEUaHggXORR1JSRDLhG6b9LORGuw1iw6WkoiCKaBMaN+2cufPghmUla0S73JxI/3Wv5AbBJXtUZGDBuc7N/OhDBNwhN5hlpiole0R27XXcU=
---

# english_reading 测试基线与覆盖审计报告

| 项目 | 内容 |
|---|---|
| 审计日期 | 2026-12-30 |
| 审计对象 | 离线测试门禁 `scripts/gate.sh full` + `test/manifest.json` + `test/cases/` 全部 17 个用例 |
| 代码基线 | HEAD `86016d5`（工作区另有 2 个未跟踪文件：`output/F3-FULL-TEST-20261230.md`、`output/evidence-20261230/`） |
| 运行环境 | macOS 27.3.1 / Node v26.15.1 / 本地 spaCy 服务 `127.0.0.1:8765` 在线（`en_core_web_sm` 3.8.21，PID 14519） |
| 审计方式 | ① 实跑门禁 ② 源码逐条核查 ③ **故障注入实验**（故意破坏实现，检验断言能否失败）④ 独立复算关键指标 |
| 结论定性 | 测试套件**不是伪测试**（注入 6 组缺陷，断言均能捕获）；真实性问题集中在**覆盖缺口、容忍度与统计口径**，而非假断言 |

---

## 0. 结论摘要

| 维度 | 判定 | 关键依据 |
|---|---|---|
| 门禁可执行性 | **通过** | `GATE full PASS`，exit 0，17 用例 / 763 断言 / 24.3s |
| 断言真实性（能否失败） | **成立** | 6 组注入全部被捕获（最低 1 条 FAIL，最高 154 条 FAIL） |
| 断言有效性（是否测真问题） | **部分成立** | 存在 4 类结构性弱断言与 1 处自指对照 |
| 统计口径可靠性 | **不成立** | manifest 声明 749 断言 vs 实测 763；3 处声明与实际不符；3 个用例不输出断言数 |
| 覆盖完整性 | **不成立** | 7 项功能零覆盖；9 个命令仅 3 个有语义断言；块缓存/事件/性能/并发/超时/打印全无覆盖 |
| **门禁对产品缺陷的拦截力** | **不成立（关键）** | 已明确记录「仍复现」的缺陷 V1（单行 11~12 词，超 `maxWordsPerChunk=6` 近一倍）**只打印 TODO，门禁不阻断** |

**一句话结论**：门禁是"能跑、能失败"的真门禁，但它**不保证配置语义**（允许 15% 的行超 `maxWordsPerChunk`）、**不保证断言被保留**（断言数不冻结）、**不保证真实链路被执行**（服务不可达时静默降级为 PASS）。这三点叠加，构成"门禁全绿 ≠ 功能合格"的系统性风险。

---

## 1. 门禁实测结果（第一步）

### 1.1 执行记录

```
$ export PATH="/opt/homebrew/bin:$PATH"
$ ./scripts/gate.sh full
```

| 阶段 | 项目 | 结果 | 实测值 |
|---|---|---|---|
| T0-1 | typecheck（`tsc --noEmit`） | ✓ 通过 | — |
| T0-2 | 试构建（输出到 `temp/gate/`，不碰线上产物） | ✓ 通过 | 产物 **371744 字节** |
| T0-3a | external 边界（产物含 `require("obsidian")`） | ✓ 通过 | — |
| T0-3b | 未打包 CodeMirror 副本 | ✓ 通过 | — |
| T1-0 | 从 `src/` 现场构建测试 bundle | ✓ 通过 | **13 个产物** |
| T1 | 全量离线断言 | ✓ 全绿 | **17 用例 / PASS 17 / FAIL 0 / 断言 763 / 24.3s** |
| — | 门禁判定 | **GATE full PASS** | exit code **0** |

**日志路径**：`/Users/diessen/Documents/fire_service_certification_exam/english_reading/temp/gate/full-20261230-094404.log`

### 1.2 逐用例实跑明细

| # | 用例 ID | 耗时 | 断言数 | area |
|---|---|---|---|---|
| 1 | T1-service | 645ms | 34 | F3-service |
| 2 | T1-mutex | 5734ms | 61 | mutex |
| 3 | T1-bionic | 348ms | 25 | F1 |
| 4 | T1-pos | 635ms | 46 | F2 |
| 5 | T1-beeline | 361ms | 42 | F5 |
| 6 | T1-settings | 307ms | 6 | settings |
| 7 | T1-cache | 324ms | 21 | F3-service |
| 8 | T1-chunk | 351ms | 26 | F3 |
| 9 | T1-integration | 2261ms | 31 | F3 |
| 10 | T1-overlay | 9927ms | 94 | F3+F4 |
| 11 | T1-integration-smoke | 1672ms | 46 ⚠️声明值 | all |
| 12 | T1-dom-smoke | 331ms | ok ⚠️不入统计 | lib-dom |
| 13 | T1-features-smoke | 553ms | ok ⚠️不入统计 | F1+F4 |
| 14 | T1-break-snapshot | 133ms | 274 | F3 |
| 15 | T1-snap | 85ms | 32 | F3 |
| 16 | T1-f5-cjk | 329ms | 12 | F5 |
| 17 | T1-f3-level | 338ms | 13 | F3 |

> 耗时最长 T1-overlay（9927ms）与 T1-mutex（5734ms）都用 `esbuild` 现场从 `src/` 构建，占总耗时 64%。总时长 24.3s 可接受。

### 1.3 门禁机制的正面设计（应保留）

| 优点 | 依据 |
|---|---|
| 测试 bundle 从 `src/` 现场构建，产物不入库 | `.gitignore` 含 `test/cases/*.bundle.mjs`；`git ls-files test/cases` 确认跟踪的 bundle 数为 **0**。因此不存在"测旧产物"风险 |
| 验证与部署分离 | `gate.sh` 注释明示 `fast/full` 只做试构建到 `temp/gate/`，绝不覆盖 `.obsidian/plugins` 线上产物 |
| 失败即 `exit 1`，不吞错误 | `set -uo pipefail`；`run_t0`/`run_t1` 均以返回值置 `FAILED=1` |
| 产物合法性有独立检查 | T0-3 检查 `require("obsidian")` 存在、无 `class EditorView` |
| 断言基座正确 | 各用例均为 `pass = rows.filter(r=>r.pass).length; fail = rows.length - pass; process.exit(fail===0?0:1)`，无恒真断言 |

---

## 2. 逐用例真实性判定表（第二步）

判定维度：**R**=断言能否真失败（真实性）、**E**=是否测真实问题（有效性）、**C**=覆盖是否充分（完整性）。

| # | 用例 | 断言真实性 | 有效性 | 完整性 | 判定依据（实测/源码） |
|---|---|---|---|---|---|
| 1 | T1-break-snapshot | **强** | 强 | 高 | 全仓最强用例：274 断言。注入 I1 失败 61 条、I3 失败 154 条、I4 失败 59 条。覆盖 63 句快照 + 层级序列 + 强制断点 + 文本完整性 + 幂等。**唯一缺陷见 §3 P0-3** |
| 2 | T1-overlay | **强** | 强 | 中高 | 94 断言，覆盖跨笔记隔离、精读模式命令、细窗口层级。含 3 处"不抛异常"弱断言（`g5`/`i1`/`i9`） |
| 3 | T1-mutex | **强** | 强 | 中 | 61 断言。覆盖规则表声明、`normalizeFeatures` 裁决 a1–a8、颜色通道 b1–b5、持久化写回 a6/b3/c2/d7、Notice 文案 a8、F3 无 toggle e3 |
| 4 | T1-service | **强但环境依赖** | 强 | 中 | 34 断言（服务在线）/ 28（离线）。请求体键校验、候选子集、`dep=acl` 抬级、降级 reject、时序缓存均有效。**缺陷见 §3 P0-1、P1-2** |
| 5 | T1-pos | 强 | 强 | 中 | 46 断言，`applyPos` 与 `rdx-pos-*` span 数一致、关闭无残留、缓存命中统计 |
| 6 | T1-snap | **中** | 中 | 中 | 32 断言，注入 I1/I3/I4 分别失败 16 条——能失败。**但含 15% 容忍度与 +2/+3 宽松度，见 §3 P0-4** |
| 7 | T1-beeline | 强 | 强 | 中 | 42 断言，`interpolateHue` 端点/中点精确、跨特性顺序 |
| 8 | T1-bionic | 强 | 强 | 中 | 25 断言，模式属性、前缀长度、`rdx-bio-dash`、全量 span 清单、还原逐字节 |
| 9 | T1-chunk | **中** | 强 | 中低 | 26 断言，注入 I1/I2 捕获。**但对 `markerAt` 失效（I4）零反应**——不做 marker 分类断言，见 §4 盲区 |
| 10 | T1-integration | 强 | 中 | 中低 | 31 断言，命令注册/三段落地/幂等。**9 个命令只验 3 个语义 + 总数**，见 §4 缺口 8 |
| 11 | T1-f3-level | **强** | 强 | 中高 | 13 断言（副本复跑 13/13）。注入 I1 失败 2 条、I2 失败 1 条。A1–A8 结构契约齐备 |
| 12 | T1-cache | 强 | 中 | **低** | 21 断言，服务候选缓存隔离、`setChunkEngine` 状态栏刷新。**`BLOCK_CACHE_CAPACITY=200` 块缓存零覆盖** |
| 13 | T1-settings | **弱** | 弱 | **低** | 仅 6 断言，全部是"控件存在性"（`has('词性')` 之类）。**滑杆范围、`min>max` 自愈、锁定态渲染均未断言** |
| 14 | T1-integration-smoke | 中 | 中 | 中 | 用 `assert` + `exitCode`（能失败）。**但不输出 `TOTAL=`，其 46 断言是 manifest 声明值回填，非实测** |
| 15 | T1-dom-smoke | 中 | 中 | 中 | 18 条 `assert`，不输出 `TOTAL=`，**断言数完全不入统计** |
| 16 | T1-features-smoke | 中 | 中 | 中 | 51 条 `assert`，不输出 `TOTAL=`，**断言数完全不入统计** |
| 17 | T1-f5-cjk | 强 | 强 | 中 | 12 断言，CJK 词首加粗/单字词/还原。对 F3 算法缺陷不敏感属职责边界，非缺陷 |

### 2.1 未发现的问题类型（正面确认）

经源码逐条扫描，**以下伪测试形态均不存在**：

| 形态 | 扫描方法 | 结果 |
|---|---|---|
| 恒真断言 `assert(true)` / `assert(1===1)` / `\|\| true` | 正则全仓扫描 | **0 命中** |
| 空 `catch {}` 吞异常 | 正则扫描 | **0 命中** |
| `skip` / `xit` / `describe.skip` | 正则扫描 | **0 命中** |
| `// assert...` 注释掉断言 | 行首注释扫描 | **0 命中** |
| `process.exit(0)` 提前返回 | 字符串扫描 | **0 命中** |
| 用例文件缺失 | manifest 17 条全部存在 | **0 缺失**（`run.mjs` 对 missing 也判阻断） |

---

## 3. 伪测试 / 弱测试清单（按严重度排序）

### P0-1｜真实服务不可达时，6 条真实链路断言静默消失，门禁仍 PASS

**现象**（实测，非推断）：

| 条件 | TOTAL | 第 7 段「真实服务」 | 门禁 |
|---|---|---|---|
| spaCy 服务在线 | **34** | `PASS 7) 真实服务 6/6` | PASS |
| 服务不可达（注入 `REAL_FETCH=undefined`） | **28** | **整段不打印，仅 `[INFO] 本地 spaCy 服务未启动，跳过真实链路检查`** | **PASS** |

**源码依据**（`test/cases/f3-service-test.mjs:401-413`）：

```js
// 服务未启动时只打印 INFO，不产生 PASS/FAIL，保证回归在无服务环境下仍然稳定可重复。
const ready = await real.probe(true);
if (!ready) {
  console.log('[INFO] 本地 spaCy 服务未启动，跳过真实链路检查');
} else { /* 6 条 check */ }
```

**为何是缺陷**：用例名为「真实服务」，但真实链路是**可选**的。CI/他人机器上无服务时，服务引擎的核心正确性（真实 spaCy 产出断点、助动词锚点、原子块零破坏）**完全不被验证**，而门禁依然全绿。这属于任务要求核查的"被跳过的用例"，且是**最隐蔽的一种**（无 skip 标记、无 FAIL、无告警）。

**建议**：改为三态门禁——服务在线则必须 6/6；服务离线时该用例应输出 `SKIP` 并要求 `--allow-no-service` 显式放行，否则 `fail`。

---

### P0-2｜断言数不冻结，manifest 声明与实际不符（3 处），删断言无感

**实测对照**：

| 用例 | manifest 声明 | 实测 | 差值 | 说明 |
|---|---|---|---|---|
| T1-service | 23 | **34**（在线）/ 28（离线） | +11 | 新增 §6/§7 段后未同步 manifest |
| T1-snap | 31 | **32** | +1 | 未同步 |
| T1-f5-cjk | 10 | **12** | +2 | 未同步 |
| 其余 14 项 | — | 一致或 null | 0 | — |
| **合计** | **749** | **763** | **+14** | 差值与三处之和精确相等（11+1+2=14） |

**根因**（`test/run.mjs:73-74`）：

```js
const total = out.match(/TOTAL=(\d+)/);
const asserts = total ? Number(total[1]) : (c.asserts ?? null);   // ← 无 TOTAL 时用声明值回填
```

断言数**只用于打印**，`activeFail` 判定仅看 `r.status`（exit code）。因此：

- 断言从 34 条删到 5 条，只要 exit 0，门禁 **PASS**，且报告仍显示"断言 5"；
- 用例不打印 `TOTAL=` 时（dom-smoke / features-smoke / integration-smoke），断言数取 manifest 声明值——**是声明，不是实测**。

**实际影响**：报告中"763 断言"这一数字口径不纯：34 条来自实测（service）、274/61/94… 来自实测、**46 条来自 manifest 回填**、**2 个用例（dom-smoke 18 条、features-smoke 51 条）完全不计入**。真实断言总数应 ≥ 763 + 18 + 51 ≈ 832，且需按实测重算。

**建议**：`run.mjs` 增加 `expected_asserts` 校验——实测 `TOTAL` 与基线不符（无论增减）即 fail；并为 3 个 `assert` 型用例补 `TOTAL` 输出。

---

### P0-3｜已知产品缺陷以 TODO 打印绕开门禁（V1「仍复现」却不阻断）

**实测输出**（`node test/cases/f3-break-snapshot-test.mjs`）：

```
--- TODO（待修产品缺陷，未纳入快照） ---
TODO | A1 | 从句边界与逗号错位 + 词性误判 | 已修复（可补回快照） | for 应按介词处理并使末行入栈；逗号后应优先断在标点候选处
TODO | V1 | 被动分词短语被拆 + 单行超 max | 仍复现 | 吸附不得让任一行超过 max；分词短语内部不应断开
```

**源码依据**（`f3-break-snapshot-test.mjs:771-782`）：`deviationStillBroken` 的计算结果**只用于拼接打印字符串**，随后 `console.log`，**不参与任何 `check()`，不改变 `fail` 计数，不影响 exit code**。

**缺陷严重性**：
- V1 的具体缺陷是「吸附后第 2 行达 **11~12 词**，超过 `maxWordsPerChunk=6`」，即**配置硬上限被突破近一倍**，且分词短语被拆。该缺陷**当前真实存在**，而门禁 PASS。
- 与真机报告交叉印证：`output/F3-FULL-TEST-20261230.md` 判定「F3 规则引擎 **不通过**（8 行超词数上限，最长 10 词）」。**离线门禁全绿，真机不合格**——两者不矛盾，因为离线套件本身容忍了块长违规（见 P0-4）并绕过了 V1。
- A1「已修复」仍挂在 `KNOWN_DEVIATIONS` 中，无任何"请补回快照"的强制提示，等于**修好了也没人知道**。

**建议**：`KNOWN_DEVIATIONS` 改为双向门禁——"仍复现"则 fail（缺陷不得静默存在）或至少标记 `expected-fail` 并计入报告；"已修复"则 fail 并提示移除条目、补入快照。

---

### P0-4｜块长违规被测试固化为可容忍（≤15% 的行可超 `maxWordsPerChunk`）

**源码依据**（`f3-snap-test.mjs:157-158`）：

```js
check('3) 密度取向', '超 max 行比例 ≤ 15%（v0.1 基线 24.2%）',
  overLines <= Math.ceil(totalLines * 0.15), `over=${overLines}/${totalLines}`);
```

**独立复算**（我自建脚本读 `vstf.bundle.mjs` 复算 f3-snap 的 16 句语料，未采信用例输出）：

| 指标 | 实测 |
|---|---|
| 语料句数 | 16 |
| 总行数 | 72 |
| 总断点 | 56 |
| **超 max(6) 行数** | **4 行（5.6%）** |
| 断言允许上限 | **11 行**（72×15%） |
| 最长行 | **8 词**（> max 6） |

**超限行实例**：「from rural households was far more reliable」「Students whose parents attended the meeting were asked」「about his previous employer made him uncomfortable.」「because the budget had already been approved.」

**为何是缺陷**：`maxWordsPerChunk` 是用户在设置页配置的**硬上限**（滑杆 3–10）。测试以"v0.1 基线 24.2%"为参照，把容忍度写成 15%，实质是**把已知缺陷固化为验收标准**。一旦算法退化到 14% 超限，测试仍全绿。这解释了 P0-3 中的现象。

**同类宽松度**（同文件 153-156 行）：`每句断点数 ≤ 理论断点数 + 2`、`行数 ≤ 理论行数 + 3`、`总断点数 ≤ 理论值 1.3 倍`——三处均为"容忍型"断言，与"精度打磨"目标方向相反。

**建议**：块长改为硬约束——`overLines === 0`（或仅允许 `max+1` 且比例 ≤2%）；把 15% 容忍度作为**产品缺陷登记**而非验收阈值。

---

### P1-1｜3 个用例不输出 `TOTAL=`，其断言永不进入统计

`dom-smoke.mjs`（18 条 `assert`）、`features-smoke.mjs`（51 条 `assert`）、`integration-smoke.mjs`（47 条 `assert`）使用 `assert(cond,msg)` + `process.exitCode` 模式，**不打印 `TOTAL=`**。后果：前两者断言数为 `null`（报告显示 "ok"），后者取 manifest 声明值 46。三者合计约 116 条断言处于**统计盲区**。

### P1-2｜自指断言：用被测函数自身当期望值（同源对照）

| 位置 | 断言 | 问题 |
|---|---|---|
| `f3-service-test.mjs` 4.4 | `lineEls.length === planVstfLines(text, CH).lines.length` | 期望值来自 `planVstfLines`，与被测 `applyChunkAsync` 共享同一规划层。若规划层有共因缺陷，两边同错仍 PASS |
| `f3-service-test.mjs` 2.3 | 服务断点须为 `RuleBreakProvider` 断点子集 | 两引擎共用同一吸附逻辑，非独立 gold |

约束力仍存在（`expectLines > 1` 保证了非平凡），但**无法发现共因缺陷**，需以独立 gold 补充。

### P1-3｜弱断言：只判"有没有错"，不判"错得对不对"

| 位置 | 断言 | 弱点 |
|---|---|---|
| `f3-service-test.mjs` 4.1–4.3 | `/health 失败 → sync reject` 用 `!!r1.err` | 抛 `TypeError` 也算通过；未校验错误类型/消息/可重试性 |
| `f3-overlay-test.mjs` 482/557/579 | 「调用命令不抛异常」`threw === null` | 命令"什么都没做"也算通过 |
| 全仓统计 | `!== undefined` / `> 0` 类粗判 | 约 50 处 |

### P2-1｜快照重录无恶化检测

`f3-break-snapshot-test.mjs` 的 63 句 `SNAPSHOT` 由 `temp/gen-break-snapshot.mjs` 回填，文件头明示"勿手改数字"。但**测试不校验"重录是否掩盖了恶化"**——算法退化后重跑生成器，快照随之下移，门禁照样绿。仅有 `KNOWN_DEVIATIONS 不得进入快照` 一条保护。

---

## 4. 覆盖缺口清单（第三步）

**源码规模**：`src/` 共 **6449 行**（`main.ts` 1360、`lib/vstf.ts` 1292、`settings.ts` 594、`features/focus.ts` 639、`lib/segment.ts` 394、`lib/pos-analyzer.ts` 342、`features/chunk.ts` 334、`lib/dom.ts` 278、`features/bionic.ts` 271、`features/pos.ts` 261、`features/beeline.ts` 224、`lib/mutex.ts` 201、`lib/types.ts` 191、`lib/planner.ts` 68）。

### 4.1 零覆盖（断言命中 = 0）

| # | 功能点 | 源码位置 | 风险 | 优先级 |
|---|---|---|---|---|
| 1 | **`active-leaf-change` 事件** | `main.ts:1279`（全插件**唯一** `workspace.on` 注册） | 切换笔记时 F3 状态/按钮态不刷新，正是已知缺陷 P1-1 的成因，却无任何断言 | **P0** |
| 2 | **性能 / 耗时基线** | `vstf.ts:1292` 行纯函数层、`chunk.ts` DOM 循环 | 无任何 benchmark；吸附算法对长文档的 O(n²) 退化无约束 | **P0** |
| 3 | **引擎重探窗口 `ENGINE_REPROBE_MS=60_000`** | `chunk.ts` 的 `consumeEngineReprobeSlot()`；`main.ts:1087` 命令 `rescan-chunk-engine` | 引擎切换后 60s 内不得重探的行为未验证；该命令**无任何行为断言** | **P0** |
| 4 | **块缓存 `BLOCK_CACHE_CAPACITY=200`** | `types.ts:172` | LRU 淘汰/容量封顶/跨笔记污染未验证（f3-cache 测的是服务候选缓存，非块缓存） | P1 |
| 5 | **服务超时边界** | `HttpBreakProvider(base, timeout)`，实测 400ms / 1500ms | 只测"reject"，未测"超时后是否降级到规则引擎""慢响应是否阻塞主线程" | P1 |
| 6 | **并发 / 竞态 / stale 渲染** | `renderEpoch` / `isRenderStale` 类逻辑 | 快速切换笔记、连续重渲染时的乱序写入未验证 | P1 |
| 7 | **打印 / `prefers-reduced-motion`** | `styles.css` 的 `@media print`、reduced-motion 分支 | 打印预览与动效降级完全未测 | P2 |

### 4.2 部分覆盖（有断言但语义不全）

| # | 功能点 | 现有覆盖 | 缺口 |
|---|---|---|---|
| 8 | **9 个命令** | `f3-integration` 验 `toggle-chunk`/`toggle-beeline`/`toggle-pos` 存在 + 总数=9；`integration-smoke` 验 7 个 id 齐全 + `toggle-all` 关闭后无 `data-rdx`；`f3-overlay` 验 `enter-focus-reading` 仅到"提示文案 + 不抛异常" | **`cycle-preset`、`rescan-chunk-engine` 零语义断言**；`enter-focus-reading` 未验精读模式实际效果；`toggle-focus`/`toggle-bionic` 仅有 id 存在性 |
| 9 | **设置页** | `f1-settings-test.mjs` 6 条，全部"控件存在性" | 滑杆取值范围（min 2–4 / max 3–10）、`min>max` 自愈、锁定项禁用态与提示文案、`bindHostUpdates` 订阅解绑均无断言 |
| 10 | **编辑器模式** | 2 条（`g9` 早退、`features-smoke` 编辑器内不启用） | live preview / source mode 下 F3 行为、`editorSupport` 开关效果未测 |
| 11 | **F3 marker 分类** | `f3-snap`/`f3-break-snapshot` 有 marker 断言 | **`f3-chunk-test` 对 `markerAt` 失效零反应**（注入 I4 时该用例 26/26 全绿），单测层次未覆盖 marker |

### 4.3 覆盖缺口与真机结论的矛盾点（需最高优先级处理）

| 事实 | 来源 |
|---|---|
| 离线门禁：F3 相关 7 个用例（service 34 + break-snapshot 274 + overlay 94 + integration 31 + snap 32 + chunk 26 + level 13）全部 PASS，合计 **504 断言** | 本次实测 |
| 真机报告：**「F3 意群切分 · 规则引擎 不通过」**（硬断点漏断、8 行超词数上限、最长 10 词） | `output/F3-FULL-TEST-20261230.md` |
| 离线复算：f3-snap 语料 72 行中 **4 行超 max（5.6%）**，最长 8 词 | 本次独立复算 |

三者一致地指向同一结论：**离线套件因 15% 容忍度 + V1 绕行，无法拦截"块长超配置上限"这一类缺陷**。这是测试套件当前最严重的覆盖失效点。

---

## 5. 优先级建议

### P0（阻断级，建议下一轮立即处理）

| # | 动作 | 验收判据 |
|---|---|---|
| 1 | 块长改为硬约束 | `f3-snap` 的 `overLines === 0`（或 `max+1` 且 ≤2%）；f3-snap 语料 4 行超限降至 0；V1 案例的行长 ≤6 词 |
| 2 | `KNOWN_DEVIATIONS` 双向门禁 | "仍复现" → fail；"已修复" → fail 并提示移除。V1 修复前门禁应为红 |
| 3 | 真实服务改为三态门禁 | 服务离线时输出 `SKIP` 并要求显式 `--allow-no-service`；默认离线即 fail |
| 4 | 断言数冻结 | `run.mjs` 校验实测 `TOTAL` 与 `test/baseline-asserts.json` 完全一致，任何增减即 fail；修正 manifest 三处不符（23→34、31→32、10→12） |
| 5 | 为 `active-leaf-change` 补用例 | 切换笔记后 F3 按钮态/阶梯行状态断言；覆盖已知缺陷 P1-1 |
| 6 | 为块长/密度建立**独立 gold** | 不用 `planVstfLines` 自身当期望；人工标注每句理想块长上限 |

### P1（有效性级）

| # | 动作 | 验收判据 |
|---|---|---|
| 7 | 3 个 `assert` 型用例补 `TOTAL=` 输出 | 763 → 约 832，全部为实测值 |
| 8 | 补 `cycle-preset` / `rescan-chunk-engine` 行为断言 | 预设循环切换的 4 个状态迁移、60s 窗口内不重探 |
| 9 | 补块缓存 `BLOCK_CACHE_CAPACITY=200` 的 LRU 断言 | 插入 201 条后 size==200 且最旧被淘汰 |
| 10 | 补服务超时边界 | 超时后降级到规则引擎且文本零损坏；慢响应不阻塞 |
| 11 | 降级断言细化 | 校验 err 为 `Error` 且 message 含预期关键字，禁用 `!!err` |
| 12 | 设置页补滑杆/锁定断言 | min 2–4、max 3–10、`min>max` 自愈、锁定项 disabled |

### P2（健壮性级）

| # | 动作 |
|---|---|
| 13 | 补性能基线（134 词段落 + 20 句 ×30 词的耗时上限，同机对照） |
| 14 | 补并发/乱序渲染（快速切换笔记时 `renderEpoch` 生效） |
| 15 | 补打印与 reduced-motion 断言 |
| 16 | `f3-chunk-test` 补 marker 分类断言（消除 I4 盲区） |
| 17 | 快照重录加"恶化检测"：重录后与上一版逐句 diff，恶化条数 >0 即 fail |

---

## 附录 A｜故障注入实验（断言真实性证明）

**方法**：把 `test/cases/*.mjs` 与 `*.bundle.mjs` 复制到隔离目录，仅修改副本中的实现（不改仓库任何文件），再用 `node` 直跑，观察用例能否 FAIL。

| 注入 | 破坏内容 | f3-snap | f3-break-snapshot | f3-chunk | f3-level | f5-cjk |
|---|---|---|---|---|---|---|
| **I1** | `deriveLevels` 短路返回 `level=0, marker='nest'` | ✅ **FAIL**（崩溃无 TOTAL） | ✅ **FAIL 61/274** | ✅ FAIL 1/26 | ✅ FAIL 2/13 | ⭕ 不适用 |
| **I2** | `clearChunk` 直接 `return`（不清除） | — | — | ✅ **FAIL 5/26** | ✅ FAIL 1/13 | — |
| **I3** | `classifyLineStarter` 恒返回 `'plain'` | ✅ **FAIL 16/32** | ✅ **FAIL 154/274** | ✅ FAIL 1/26 | — | ⭕ 不适用 |
| **I4** | `markerAt` 恒返回 `'sentence'` | ✅ **FAIL 4/32** | ✅ **FAIL 59/274** | ❌ **未捕获** | — | ⭕ 不适用 |

**结论**：
1. 断言**真实有效**——6 组注入中 5 组被捕获，最高 154 条 FAIL，不存在"永远为真"的断言体系。
2. 唯一盲区：`f3-chunk-test` 对 `markerAt` 失效无反应（它不做 marker 分类断言），已在缺口 §4.2-11 登记。
3. `f5-cjk` 对 F3 算法缺陷不敏感属职责边界，非缺陷。

## 附录 B｜独立复算命令（可复现）

```bash
cd /Users/diessen/Documents/fire_service_certification_exam/english_reading
export PATH="/opt/homebrew/bin:$PATH"

# 1) 全量门禁（约 25s）
./scripts/gate.sh full

# 2) 真实服务覆盖度对照：服务在线时应为 34 断言
node test/cases/f3-service-test.mjs | grep -E "7\) 真实服务|TOTAL"
curl -s http://127.0.0.1:8765/health      # 期望 {"status":"ok", ...}

# 3) 已知缺陷是否仍复现（应为红色，当前为绿色）
node test/cases/f3-break-snapshot-test.mjs | grep TODO

# 4) 块长复算：f3-snap 语料 72 行中应 0 行超 max=6（当前 4 行）
node test/cases/f3-snap-test.mjs

# 5) 机器可读结果（当前 gate.sh 未使用 --json，属证据缺口）
node test/run.mjs --json > temp/t1-result.json
```

## 附录 C｜证据与产物路径

| 项 | 路径 |
|---|---|
| 门禁日志（本次） | `temp/gate/full-20261230-094404.log` |
| 本报告 | `output/TEST-BASELINE-COVERAGE-AUDIT-20261230.md` |
| 真机全功能报告（交叉印证） | `output/F3-FULL-TEST-20261230.md` |
| 真机证据目录 | `output/evidence-20261230/`（39 项） |
| 注入实验工作区（隔离副本） | 会话 temp 下 `inject_a/`、`inject_lvl/` |
| 断言语义清单（413 条提取） | 会话 temp 下 `assertions_all.txt` |

## 附录 D｜审计边界（本报告未做的事）

1. **未修改仓库任何文件**：`src/`、`test/`、`styles.css`、`scripts/` 均只读；注入实验全部在会话 temp 的隔离副本中进行。
2. **未重新做真机测试**：真机结论引用 `output/F3-FULL-TEST-20261230.md`，仅用于交叉印证。
3. **未审计 spaCy 服务端代码**（`tools/vstf-service/`）：本报告只覆盖插件侧。
4. **未评估 spaCy 服务在真实语料上的语言学质量**：只确认了它在线、返回合法候选、6 条断言通过。
5. **`f3-break-snapshot` 的 63 句快照正确性未逐句人工复核**：只验证了其保护机制（KNOWN_DEVIATIONS 不入快照）与注入敏感性。

---

*（内容由AI生成，仅供参考）*
*（内容由AI生成，仅供参考）*
