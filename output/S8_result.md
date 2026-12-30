---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_4239de06034011f2b7a2525400f8a581
    ReservedCode1: CcZw+y+rlIzjRqhP6Pam09bRyTnVaWz/x8xf9CoxXbjLEAHjGI/d0B1Azu7UORK2fp7uK4nvq8iO3FYdFgLkPcBD4KINvL5ugTKuWB997UPqxIHK+fcodBBUfgPZ/rw2xnHcdMosyxy5WmwtAJ22ICTTQP3IPZQuzObeC8Y1cxGR2T8F0LC93FLSzSA=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_4239de06034011f2b7a2525400f8a581
    ReservedCode2: CcZw+y+rlIzjRqhP6Pam09bRyTnVaWz/x8xf9CoxXbjLEAHjGI/d0B1Azu7UORK2fp7uK4nvq8iO3FYdFgLkPcBD4KINvL5ugTKuWB997UPqxIHK+fcodBBUfgPZ/rw2xnHcdMosyxy5WmwtAJ22ICTTQP3IPZQuzObeC8Y1cxGR2T8F0LC93FLSzSA=
---

# S8 spaCy 服务中心化打磨 · 交付说明

日期：2026-12-29
状态：closed（门禁全绿、已部署、真机验证通过）

## 一、目标

用户明确要求：意群切分必须以 **spaCy 服务**为核心，不使用规则模式兜底。本轮据此把 spaCy 从"可选增强"提升为"候选与层级的权威来源"。

## 二、改动清单

### 1. 服务后起自愈（`src/main.ts`）

问题：原逻辑只在启用 F3 那一刻探活一次，先开 Obsidian、后启服务时永远停在规则引擎。
处理：新增 `reprobeEngineOnActivate()`，挂 `window.focus` / `document.visibilitychange`，5s 节流 + `probe(true)` 绕过 30s TTL；开启 F3 时立即探活一次。不引入定时器。

### 2. 服务候选消费（`src/lib/vstf.ts`）

- 新增 `depToMarker()`：`advcl/acl/relcl/ccomp/xcomp/csubj/mark/dep → nest`，`cc/conj/preconj → coordinator`，`prep/agent → prep`，`punct → punct`，其余 `plain`。
- 服务分支不再一律 `plain`：dep 分档真正进入吸附评分。
- 服务分支补 `isBadLineEnd` 防护：行尾裸功能词先丢弃，紧跟标点则降级 `punct`。
- **丢弃可回退**：若严格口径下候选归零，会用放宽口径重收集一次，避免掉进"强制断行"产出候选集之外的硬切断点（真机门禁实测发现）。

### 3. 层级由 spaCy 决定（`src/lib/vstf.ts`）

`deriveLevels(text, breaks, hints)` 新增 dep 提示：

- `dep ∈ {nest, coordinator}` → 以 dep 为准（spaCy 说这是从句/并列，就按从句/并列处理）；
- `dep ∈ {prep, punct, plain}` → 沿用文本判定，保护"介词 + 关系代词 = 关系从句"（否则 `in whose dominions` 会被 `dep=prep` 降档，后续 PP 被误判成连续 PP 链而多抬一级）。

效果：行首分词（文本词表判不出从句）在 spaCy 给出 `acl` 时正常抬级，实测段 6 `frolicking in the trees` 从 L1 修正为 L2。

### 4. 服务端候选质量（`tools/vstf-service/server.py`）

- `_effective_dep()`：`dep='dep'` 且 tag 为动词形态 → 归一为 `acl`（修 `raised about thirty paces` 整块缺失）。
- 新增句读边界候选：`, ; : —` 之后的成分起首主动作为候选返回（`dep='punct'`，层级仍取真实依存路径）。修 `and secret passage; every square had a communication` 这类跨分句长行。
- `prep` 从 `INDENT_DEPS` 移出（仍保留为候选），`level` 语义改为"从句绝对嵌套深度"。

### 5. 两引擎共享短语闭包（`src/lib/vstf.ts`）

`FIXED_PHRASES` + `isInsideFixedPhrase()`：`as if / as though / so that / rather than / according to / because of` 等 20 条固定短语不得从内部拆开，规则与服务同口径。

## 三、质量实测（`测试.md` 9 段，窗口 2/6）

| 指标 | 改造前 | 改造后 |
|---|---|---|
| 行尾裸功能词（service） | 6 | **0** |
| 行尾裸功能词（rule） | 1 | **0** |
| 总行数 rule / service | 168 / 166 | 167 / 168 |
| 段 9 断点数 rule vs service | 28 vs 27 | **28 vs 28（SAME）** |

典型劣化消除：`could open or / shut them`、`The valley, wide and / fruitful`、`On one part were flocks and`、`was built as / if Suspicion…`、`without need / of reparation`。

残留差异（判定为 spaCy 更准，保留）：段 6 三个并列分词独立主格，spaCy 判 `acl` 抬到 L2，规则判 L1。

## 四、门禁与部署

- `npx tsc --noEmit` 通过；`npm run build` 通过。
- `./scripts/gate.sh full`：**17 用例 / 754 断言 / 24.1s / 0 FAIL**，日志 `temp/gate/full-20261229-122513.log`。新增 2 条断言：`dep=acl` 抬级、无 dep 回退文本判定。
- 部署：`.obsidian/plugins/english-reading/main.js`，sha256 `f623beb29c089e97072e65931901356e5ca39f48fbbd7a6455eeaf51b9daa53e`。

## 五、真机验证（CDP，未做任何界面操作）

- 重启 Obsidian（净化 `DYLD_*`，`--remote-debugging-port=9222`）；
- `document.hidden = false`；`engine = service`；`chunkSession.size = 1`；`rdx-vstf-line = 148`；
- 层级序列 L0/L0/L0/L0/L1/L1/L2/L3，与离线 service 输出逐行一致；
- 服务端日志 74 次 `POST /candidates`，确认走的是真实 spaCy 服务而非规则路径。

## 六、层级口径的取舍（重要）

若直接采用服务端返回的 `level` 覆盖客户端派生层级，实测一致率仅 **26.1%**（prep 计层）/**37.6%**（不计层）。原因不是精度问题，而是两者语义不同：

- 客户端：**栈递进相对深度**（v0.2 裁决：单介词不抬级，连续 PP 链抬一级）——表达"层层修饰"的视觉递进；
- 服务端：**到 ROOT 的绝对依存深度**——连续 PP 链会被拉平到同一层。

因此最终口径：**断点在哪儿、这一处是什么成分（nest/coordinator/prep/punct）由 spaCy 决定；如何把成分映射成视觉缩进沿用产品裁决**。这不是规则兜底，因为规则不再决定"是不是边界"，只决定"同层还是下一层"的版式表达。

## 七、遗留

- 变更未提交 git（等用户指令）。
- `Cmd+P` 打印预览人工目视确认。
- popout 独立弹出窗维持 known-limitation（R12/N3/D9/D10）。
*（内容由AI生成，仅供参考）*
