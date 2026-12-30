# english_reading 剩余待办收口实施报告

- 日期：2026-12-30
- 仓库：`/Users/diessen/Documents/fire_service_certification_exam/english_reading`
- 基线 HEAD：`8ac6381`（工作区未提交改动即本轮成果）
- 部署目标：`/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading`
- 结论：**四项待办全部收口；`scripts/gate.sh full` 实测 PASS（25 用例 / 1045 断言 / 0 FAIL / 0 SKIP）；10 项故障注入全部按预期 FAIL；A1 / V1 / F3-SNAP-OVERFLOW 三条缺陷按既定策略继续押后，清单条目一字未改。**

---

## 一、待办收口对照

| # | 待办 | 状态 | 关键证据 |
|---|---|---|---|
| 1 | 引擎切换状态不一致（`setChunkEngine` 不重排） | 已修复 | `T1-engine-switch` 28 断言；注入 S8 / S9 均 FAIL |
| 2 | 互斥提示自相矛盾（同一操作两条提示） | 已修复 | `T1-mutex` 67 断言（新增 h1–h6）；注入 S17 FAIL |
| 3 | 补齐覆盖缺口（6 类场景） | 已补齐 | 新增 7 个用例、合计 167 断言；对应 8 项注入 |
| 4 | 构建部署 + 产物指纹 | 已完成 | `main.js` 371,931 B / sha256 `ee7bbea7…3092` |
| — | 规则引擎切分算法缺陷（A1 / V1 / F3-SNAP-OVERFLOW） | **按令押后** | `test/known-deviations.json` 三条未改动，门禁日志仍逐条回显 |

门禁规模变化：用例 **18 → 25**，断言 **878 → 1045**，manifest `total_asserts` 同步为 1045，运行器逐用例精确比对（漂移即 FAIL）。

---

## 二、缺陷 1：引擎切换只改口径、不改画面

### 2.1 根因

`setChunkEngine()` 承担了三件事——写字段、刷状态栏、刷 F3 按钮——**唯独不触发重排**。是否重排被散落到各调用方自行补 `this.refresh()`，于是出现两类漏洞：

- **漏补**：`detectChunkEngine()` 的自动升级路径、`rescanChunkEngineManually()` 都曾各自手写 `refresh()`；新增/改动任一路径时极易漏掉，一漏就长期停在「状态栏=服务 / 屏幕=规则产物」。
- **不该补却补**：`applyChunkTo()` 的规则分支升级、`applyChunkByService()` 的降级，都发生在「某一篇笔记正在渲染」的中途，这里就地 `refresh()` 会与在途渲染互相撕扯，产出双份结构或半新半旧混排。

即：根因不是「少写了一行 refresh」，而是**「切引擎 → 重排」这条不变式没有单一承载点**，正确性依赖每个调用方自觉。

### 2.2 修复：把不变式收进 `setChunkEngine`

契约改为：**引擎真实变化 → 状态栏/按钮更新后必须重排；只有在渲染链路内部才允许推迟，且推迟必须有兜底补排。**

```ts
private setChunkEngine(engine: ChunkEngine, opts: { rerender?: boolean } = {}): void {
  const changed = this.chunkEngine !== engine;
  this.chunkEngine = engine;
  this.updateStatus();
  this.updateChunkButton();
  if (!changed) return;                    // 幂等：口径不变就不重排
  if (opts.rerender === false) {           // 渲染途中：只置位，不撕扯在途渲染
    this.engineDirty = true;
    return;
  }
  this.refresh();                          // 其余一切路径：口径与画面同刻生效
}

private flushEngineDirty(): void {         // 收尾补排，兜住「推迟」的那一侧
  if (!this.engineDirty) return;
  this.engineDirty = false;
  this.refresh();
}
```

四条路径的收敛结果：

| 路径 | 改动前 | 改动后 |
|---|---|---|
| `detectChunkEngine()` 启动/激活探测就绪 | 手写 `updateStatus + updateChunkButton + refresh` 三连 | 只调 `setChunkEngine('service')`，由契约驱动 |
| `rescanChunkEngineManually()` 手动重新探测 | `setChunkEngine` + 手写 `refresh()` | 只调 `setChunkEngine('service')` |
| `applyChunkTo()` 规则分支命中重探槽 | `setChunkEngine('service')` → 就地 refresh（与在途渲染冲突） | `{ rerender: false }` + 本块随即按服务引擎重绘 + 收尾补排 |
| `applyChunkByService()` 降级 | 同上 | `{ rerender: false }` + 收尾补排 |

兜底点：`renderAll()` 与 `renderNote()` 收尾各调一次 `flushEngineDirty()`；`onunload()` 把 `engineDirty` 复位为 `false`，避免卸载后仍有排程把已释放容器拉回来。

**中间不一致窗口的界定**：`rerender:false` 分支存在一个「毫秒级」窗口——状态栏已切、画面尚未重排。该窗口被限定在单次同步渲染的栈内（`applyChunk*` 返回后立即由 `renderAll/renderNote` 收尾刷新），不跨越任何 `await` 之后的用户可感知帧，且不会累积（`engineDirty` 是布尔标记，多次切换只补排一次）。这是「不与在途渲染互撕」的必要代价，用例 2) 与 3) 对此有硬断言：补排后 `最近一次渲染引擎 === 状态栏口径`，且渲染次数稳定收敛（不递归、不重复）。

---

## 三、缺陷 2：一次操作两条矛盾提示

### 3.1 根因（两处叠加）

1. **文案层**：`MUTEX_RULES` 里 `beeline-exclusive` 的锁定原因是「与 F2（Beeline）互斥，**已自动关闭**：F2 独占 color 通道。」——这句话描述的是「被关掉」，但它的使用场景恰恰是「请求开启、被拒绝」。`settings.ts` 用它拼出「F5 不可开启：与 F2 互斥，**已自动关闭**…」，一句话里同时说「不可开启」和「已自动关闭」。
2. **出口层**：设置页开关守卫在 `lockedKeySet.has(key)` 分支自己弹了一条 `Notice`，随后又走 `onFeatureChange` → `applyFeatureToggle` 的 `blocked` 分支弹第二条。同一次点击两条提示，且第一条的语义因为 (1) 而自相矛盾。

### 3.2 修复

- 文案改为描述「互斥事实」而非「关闭动作」：`与 F2（Beeline）互斥：F2 独占 color 通道，两者不能同时开启。`
- 设置页守卫删掉自带 `Notice`，改为 `if (value) void this.onFeatureChange(row.key, value);`——**提示唯一出口收敛到 `applyFeatureToggle` 的 `blocked` 分支**，被拒绝原因照旧完整保留。

结果：一次操作一条提示；拒绝场景说「不可开启 + 为什么」，自动关闭场景说「已自动关闭 + 关了谁」，两者不再串味。

---

## 四、逐文件改动清单

### 4.1 源码（3 个文件，脚本层面共 55 行变更）

| 文件 | 变更 | 摘要 |
|---|---|---|
| `src/main.ts` | +47 −9 | 新增 `engineDirty` 字段与 `flushEngineDirty()`；`setChunkEngine` 改签名 `(engine, opts?)` 并内置重排契约；`detectChunkEngine` / `rescanChunkEngineManually` 删除手写 `refresh`；`applyChunkTo` 升级点与 `applyChunkByService` 降级点改 `{ rerender: false }`；`renderAll` / `renderNote` 收尾补排；`onunload` 复位标记 |
| `src/lib/mutex.ts` | ±2 | `beeline-exclusive` 两条锁定原因去掉「已自动关闭」，改为「两者不能同时开启」 |
| `src/settings.ts` | ±2 | 锁定开关守卫删除自带 `Notice`，改由 `onFeatureChange` 统一出口 |

`git diff --stat` 实证：`src/` 仅此三文件；**规则引擎切分/吸附相关文件（`src/lib/vstf.ts`、`src/lib/planner.ts`、`src/lib/break-snapshot.ts`、`src/lib/snap.ts`）diff 为空**，与「不得触碰断点选择与吸附逻辑」一致。

### 4.2 测试（3 改 7 新增）

| 文件 | 变更 |
|---|---|
| `test/cases/mutex-test.mjs` | 新增 P4 提示一致性断言 h1–h6；`unitMod` 改为 esbuild 现场构建 `temp/mutex-unit.bundle.mjs`，不再 import 陈旧产物；61 → 67 断言 |
| `test/cases/f3-cache-singleton-test.mjs` | 适配 `setChunkEngine` 新签名与 `{ rerender: false }` 调用形态 |
| `test/run.mjs` | 用例 PASS 后回显 `DEVIATION |` 明细行，避免「用例通过即把仍复现缺陷藏起来」 |
| `test/manifest.json` | 登记 7 个 active 用例、断言数回写，`total_asserts` 878 → 1045 |
| 新增 `test/cases/main-engine-switch-test.mjs` | 28 断言 |
| 新增 `test/cases/main-engine-reprobe-test.mjs` | 23 断言 |
| 新增 `test/cases/f3-probe-boundary-test.mjs` | 23 断言 |
| 新增 `test/cases/f3-block-cache-test.mjs` | 20 断言 |
| 新增 `test/cases/main-multi-pane-test.mjs` | 19 断言 |
| 新增 `test/cases/main-unload-test.mjs` | 27 断言 |
| 新增 `test/cases/a11y-print-test.mjs` | 21 断言 |

---

## 五、新增用例与覆盖缺口对齐

| 缺口 | 用例 | 断言 | 覆盖要点 |
|---|---|---:|---|
| 引擎切换一致性 | `T1-engine-switch` | 28 | 切换驱动重排恰好一次、幂等、`rerender:false` 收尾补排、口径重排一致（无「栏=规则/屏=服务」）、reprobe 自动重排、源码锚点 |
| `ENGINE_REPROBE_MS=60s` 窗口（`main.ts:69/544`） | `T1-engine-reprobe` | 23 | 常量口径、窗口内不探活（59.999s 边界仍拒）、放行后刷新时间戳、就绪升级、未就绪保持规则、降级记账 |
| 服务超时边界（不可达 vs 超时） | `T1-probe-boundary` | 23 | 拒连快速失败、挂起撑满阈值被 `AbortSignal` 掐断、连续 3 次不累积、两类失败耗时差 > 300ms 可分辨、**不传参时的生产默认阈值真实生效**、200/500 判定、`/health` 命中计数 |
| `BLOCK_CACHE_CAPACITY=200` 淘汰（`lib/types.ts:172`） | `T1-block-cache` | 20 | 容量上限常量、**LRU 语义（命中即提升，刚命中的不被淘汰）**、满了才淘汰、容量归一、stats 语义 |
| 多窗格并发渲染 | `T1-multi-pane` | 19 | 多容器并发、单篇会话隔离、容器绑定、代次保护（过期写入被丢弃）、单篇重建隔离、幂等 |
| `onunload` 清理（`main.ts:346`） | `T1-unload` | 27 | DOM 零残留、`chunkSession` / `noteContainers` / `settingsListeners` 清空、卸载后幂等、宿主清理顺序、源码锚点 |
| 打印与 reduced-motion | `T1-a11y-print` | 21 | `@media print` 存在性与 F4 复位（color/opacity/display）、`prefers-reduced-motion` 覆盖面、运行时属性与 CSS 选择器耦合、交付口径（styles.css 非空且被打包投递） |

---

## 六、故障注入自证（10 项，全部按预期 FAIL）

方法：把仓库整体复制到会话 `temp/inject2/<tag>/`，在**副本**里篡改实现（仓库文件零字节改动），用副本 `src` 重建 bundle 后跑对应用例——**重建 bundle 是关键防线**：若沿用仓库产物，注入不可见，用例会假绿。

| 编号 | 注入内容 | 触发用例 | 实测（exit / 失败断言原文） |
|---|---|---|---|
| S8 | `setChunkEngine` 去掉 `this.refresh()` | `T1-engine-switch` | exit 1 · `FAIL 1) 切换驱动重排｜引擎变化触发整篇重排恰好一次｜n=0`；`FAIL 3) 一致｜不存在「状态栏=规则 / 画面=服务」的长期错位` |
| S9 | `renderAll` 收尾不调 `flushEngineDirty()` | `T1-engine-switch` | exit 1 · `FAIL 2) 收尾补排｜渲染后待补排标记被清除｜true`；`FAIL 2) 收尾补排｜补排不会无限递归（稳定在 2 次渲染）｜rule` |
| S10 | `HttpBreakProvider` 默认超时 1200ms → 50ms | `T1-probe-boundary` | exit 1 · `FAIL 2b) 默认超时｜不传参时撑满生产默认阈值（>= 900ms）｜52ms >= 900ms` |
| S11 | 缓存命中去掉 `delete+set`（LRU 退化为 FIFO） | `T1-block-cache` | exit 1 · `FAIL 2) LRU｜刚命中的 a 未被淘汰（命中即提升）｜calls=5` |
| S12 | `ENGINE_REPROBE_MS` 60_000 → 0 | `T1-engine-reprobe` | exit 1 · `FAIL 0) 常量｜ENGINE_REPROBE_MS = 60_000`；`FAIL 1) 窗口｜紧接着第二次调用被窗口拒绝` |
| S13 | `applyChunkTo` 不再消费重探槽 | `T1-engine-reprobe` | exit 1 · `FAIL 0) 接线｜applyChunkTo 规则分支使用 consumeEngineReprobeSlot + probe(true)`；`FAIL 2) 升级｜探活就绪后引擎升级为 service｜rule` |
| S14 | `onunload` 不清 `chunkSession` / `noteContainers` | `T1-unload` | exit 1 · `FAIL 2) 引用释放｜卸载后 chunkSession 清空｜size=1`；`FAIL 5) 源码锚点｜onunload 清空 chunkSession` |
| S15 | `isRenderStale` 忽略代次（过期写入放行） | `T1-multi-pane` | exit 1 · `FAIL 2) 代次保护｜代次失效后不再写入切块行（丢弃悬空写入）｜lines=2` |
| S16 | `styles.css` 把 `@media print` 改成 `@media print-disabled` | `T1-a11y-print` | exit 1 · `FAIL 2) 打印复位｜存在 @media print 块`；`FAIL 2) 打印复位｜F4 复位 color/opacity/display` |
| S17 | 锁定原因改回「已自动关闭」 | `T1-mutex` | exit 1 · `FAIL h1 锁定原因不含「已自动关闭」（拒绝≠关闭）｜与 F2（Beeline）互斥，已自动关闭：…` |

### 6.1 首轮自证暴露的两个「测试自身缺陷」（已修复后复验）

首轮注入 **8/10 生效，2 项未拦截**。这两处正是本轮最有价值的发现——它们说明对应断言当时并不具备证明力：

| 未拦截项 | 原因 | 修复 |
|---|---|---|
| S10（默认超时改小仍 PASS） | 用例每次都显式传 `TIMEOUT_MS` 构造 provider，**生产默认值从未被执行过** | 新增 2b) 段：不传参构造，对挂起服务实测耗时，断言 `>= 900ms` 且 `<= 3000ms`。修复后 S10 立即 FAIL（52ms） |
| S16（删 `@media print` 仍 PASS） | 用例取块的写法是 `src.indexOf('@media print')`，改名为 `print-disabled` 后**前缀仍能匹配**，等于断言永真 | `mediaBlock()` 改为正则 `@media\s+print\s*\{` 精准定位。修复后 S16 立即 FAIL |

修复后全量重跑：**合计 10 项，按预期生效 10 项，异常 0 项**（驱动器自身 `exit 0`，任一项未按预期失败则驱动器 `exit 1`）。

---

## 七、门禁实测数据

```
$ ./scripts/gate.sh full
PASS  T1-engine-switch          28 断言/28    F3-engine
PASS  T1-engine-reprobe         23 断言/23    F3-engine
PASS  T1-probe-boundary         23 断言/23    F3-service
PASS  T1-block-cache            20 断言/20    F1
PASS  T1-multi-pane             19 断言/19    F3
PASS  T1-unload                 27 断言/27    main-lifecycle
PASS  T1-a11y-print             21 断言/21    a11y
...
用例 25 个 | PASS 25 | FAIL 0 | SKIP 0 | 断言 1045/1045 | 36.5s
GATE full PASS
```

- 日志：`temp/gate/full-20261230-105257.log`
- 服务三态：spaCy 服务在线，`T1-cache` 等真实服务用例正常参与，无 SKIP。
- `npx tsc --noEmit`：通过（无输出）。
- 断言数冻结生效：manifest `total_asserts = 1045`，逐用例 `TOTAL=n` 精确比对，实测 1045/1045，漂移 0。

### 7.1 已知缺陷三条仍在输出中（门禁不因此转红，但绝不隐藏）

```
DEVIATION | id=A1 | scope=f3-break-snapshot | state=still-broken | observed=break@"for"@97 after "waiting" | expect=动介搭配（waiting for）不得被断点拆开，介词短语应与所修饰的谓语同处一行
DEVIATION | id=V1 | scope=f3-break-snapshot | state=still-broken | observed=1行超max(7) | expect=吸附不得让任一行超过 max；分词短语内部不应断开
DEVIATION | id=F3-SNAP-OVERFLOW | scope=f3-snap | state=still-broken | observed=4/72行 | rows=S1#4=7词,S5#1=8词,S7#3=7词,S15#6=7词
```

`test/known-deviations.json` 内容未作任何改动；后续修好这三条缺陷时必须删除对应条目，否则双向门禁（已消失仍登记 → FAIL）会阻断——这是刻意保留的护栏。

---

## 八、部署产物指纹

构建：`npm run build`（esbuild，`STATIC_ASSETS = manifest.json / styles.css`，直接 outfile 到安装目录）。

| 产物 | 字节数 | sha256 |
|---|---:|---|
| `main.js` | **371,931** | `ee7bbea7267a0101852113e6c55ad1d01835e71836c900d5af78f03b6e113092` |
| `manifest.json` | 298 | `7810df26fd21453579a158725ee50d057c11047610cd920433edfa7a95613bbd` |
| `styles.css` | 14,021 | `4347c261334e4c1dbb24189f08081d3976fc65bc096f5fea2a691f808bc0b8d3` |

部署目录：`/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading/`（`main.js` / `manifest.json` / `styles.css` 时间戳均为本次构建；`data.json` 未触碰）。

包内修复标记核查（esbuild 默认 `charset=ascii`，中文以 `\uXXXX` 大写转义，故按转义形态核验）：

- `engineDirty` 出现 5 次 → 新契约确实进入产物；
- `两者不能同时开启` 命中 → 新文案已生效；
- `已自动关闭` / `不可开启` 仍在 → 自动关闭路径与被拒绝路径的文案各自保留，符合预期。

---

## 九、约束复核

| 约束 | 核验方式 | 结果 |
|---|---|---|
| 不触碰规则引擎断点选择与吸附逻辑 | `git diff --stat -- src/lib/vstf.ts src/lib/planner.ts src/lib/break-snapshot.ts src/lib/snap.ts` | 空输出，未触碰 |
| 已知缺陷清单条目保持不变 | 检查 `test/known-deviations.json` | 三条未改动，门禁日志逐条回显 |
| 新增用例必须能被故障注入证明有效 | 10 项注入，副本执行 | 10/10 按预期 FAIL（其中 2 项首轮未拦截，已补强用例） |
| `gate.sh full` 必须 PASS | 实跑 | PASS，25 用例 / 1045 断言 / 36.5s |
| 断言数与 manifest 同步 | 运行器强制比对 | 1045/1045，漂移 0 |
| 源码改动逐文件列出 | 见第四章 | `src/main.ts`、`src/lib/mutex.ts`、`src/settings.ts` |

---

## 十、复现步骤

```bash
cd /Users/diessen/Documents/fire_service_certification_exam/english_reading
export PATH="/opt/homebrew/bin:$PATH"

npx tsc --noEmit                    # 类型检查
node test/build-bundles.mjs         # 重建测试 bundle
node temp/inject-driver.mjs         # 故障注入自证（10 项，期望 exit 0）
./scripts/gate.sh full              # 全量门禁，期望 GATE full PASS
npm run build                       # 构建 + 部署到 .obsidian/plugins/english-reading
```

故障注入脚本：`<会话 temp>/inject-driver.mjs`；隔离副本：`<会话 temp>/inject2/<tag>/`（每项独立目录，含 `src`、`test`、重建后的 bundle，互不污染）。

---

## 十一、遗留与风险

1. **规则引擎切分算法（押后）**：`A1`（动介搭配被拆）、`V1`（吸附超 max / 分词短语被拆）、`F3-SNAP-OVERFLOW`（16 句语料 72 行中 4 行超 6 词上限）根因同源——断点选择只要求「存在语法标记的起点」，吸附阶段无块长硬约束、不保短语完整性。修好后须删除对应清单条目并更新冻结快照。
2. **证据文件重采**（独立待办）：`f3-rule-lines.json` / `f3-lines-rule.json` 实为服务引擎副本，`16-f3-degraded-rule.png` 标注失实，真机报告「71/73 行不同」不可复现——本轮未处理。
3. **本轮修复的边界**：引擎一致性契约保证「口径与最终画面一致」，`rerender:false` 分支存在单帧级过渡窗口（栈内收敛，不跨用户可感知帧）；若后续引入异步分批渲染，需重新审视 `flushEngineDirty()` 的收尾位置。
4. **`output/TEST-HARDENING-20261230.md` 存在非本轮产生的未提交差异**（AIGC 前置元数据与重复页脚），不影响结论，未作改动。

---

## 附：产出物

- 本报告：`output/REMAINING-TODO-IMPLEMENTATION-20261230.md`
- 门禁日志：`temp/gate/full-20261230-105257.log`

*（内容由AI生成，仅供参考）*
