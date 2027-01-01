# S13 解析层主干盲区收口（G2/G4/G6）与结项（2027-01-01）

## 阶段汇报

按用户裁决取消 240 条金标语料库建设与审核脚本，直击解析层盲区。本轮只改两处：
服务端 `_spine_verbs` 补全 ROOT 主干锚点（G4/G6），客户端让 `trunk` 无条件回落 0（G2）。
门禁全绿、真机 121/121 逐行一致、真机阶梯污染 0，**算法调优正式收尾，转入日常使用**。

## 一、根因（实测，不是推断）

用对方 8 类典型例句跑真实 v3 链路（`temp/s13-eight-probe.mjs`），对照每类候选明细：

| 类 | 修复前表现 | 根因 |
|---|---|---|
| G2 插入语 | `decided to postpone the vote.` 为 L2 | `decided` 已是 `root`、`levelRole=trunk`，但 `score=0.39 < senseThreshold 0.45` → 被当 layout 继承上一行 L2 |
| G4 并列长句 | `trunkCands=[]`，`imposes` 为 plain、score 0 | spaCy `imposes` 已是 ROOT，但无逗号，兜底锚点一里 `is_spine` 只认 `_spine_verbs`，而脊柱启发式对无从句标记句不启用 |
| G6 名词性从句 | `trunkCands=[]`，`remains` 为 plain、score 0 | 同上；`remains` 是 ROOT，但 `csubj` 不计入「从句标记≥2」门槛 |

其余 5 类：G1 已修好（L0/L1/L2/L0）、G8 冒号分号已达标、G3/G7 只是版式补断。

## 二、改动（2 个文件，+39 行）

### 1. `tools/vstf-service/server.py` → `_spine_verbs`

新增 ROOT 主干锚点规则（保留原有「最后一个限定动词」启发式用于模型 ROOT 误判的长句）：

- 锚点取**主句（含并列分句）的起点**，不是谓语本身：
  - 跳过前置从句 `advcl/ccomp/xcomp/csubj/acl/relcl/conj/parataxis/appos`；
  - 并列连词（yet/but/and）与前置状语（second/In 1990）取最左，**避免断在 `it` 与谓语之间**；
  - 起点为 0 时，取谓语前最后一个句读之后的词（G2 的 `decided`）。
- 第一版曾直接锚主语子树起点，导致 G8 把 `second,` 留在行尾（trunk 落到 `supply`）；改为「主句起点」后 G8 恢复 `second, supply bottlenecks eased.`。

### 2. `src/lib/vstf.ts` → `deriveServiceLevels`

```ts
// 主干锚点（trunk）是结构决定：无论 score 多低都必须回落 0、必须是语义断点。
const isSense = !v3 || role === 'trunk' || (role !== 'inherit' && score >= runtimeServiceConfig.senseThreshold);
```

## 三、验证

### 3.1 8 类探针（`temp/s13-eight-probe.mjs`，真实 `/candidates` + `planVstfLines`）

| 类 | 修复后 |
|---|---|
| G1 | L0/L1/L2/L0，trunk@58（不变） |
| **G2** | trunk@75，`decided to postpone the vote.` → **L0**（原 L2） |
| G3 | trunk@49，`the travelers finally reached the oasis.` L0 |
| **G4** | trunk@66（yet），`yet it imposes stricter reporting rules` 整行 L0 |
| G5 | trunk@40（did），4 行全 L0 |
| **G6** | trunk@67（remains），`within a single generation` / `remains one of ...` 分行 L0 |
| G7 | 3 行 L0，介词链未切碎 |
| G8 | trunk@76（second），`second, supply bottlenecks eased.` L0 |

### 3.2 门禁

- `gate fast`：typecheck、试构建、产物合法性全过（378683 字节）
- `gate full`：**27 用例 / 1070 断言 / 0 FAIL / 36.5s**
- `gate deploy`：线上 `main.js` 378683 字节（回滚备份 `temp/backup_deploy_20270101-205644/`）
- 金标回归（`temp/s13-gold-metrics.mjs`）：召回 **60/61 = 0.984**、层级 **13/13**、`layoutRaised=0`，与 S11/S12 持平无回退

### 3.3 CDP 真机（同语料 `english-reading-visual-test.md`）

- 整窗重载后引擎=服务，123 行，`levelDist L0:60 / L1:37 / L2:24 / L3:2`，padding 严格 `level×16`
- DOM 与离线生产链路复算 **121/121 逐行一致**（`temp/s13-cdp-compare.mjs`）
- 断点 sense 57 / layout 56，**layout 抬升层级 0**（`temp/s11-cdp-pollution.mjs`）
- 相对 S12 的改善（S12 122 行 → S13 123 行，6 行改 7 行）：
  - `had built slowly lost its focus.` L1 → **L0**（主句谓语回落）
  - `the volunteers` L2 → **L0**、`cleared the road.` L1 → **L0**
  - `of the eastern tunnel,` L2 独立成行；`they discovered` L0；`had used a cheaper material` / `than the specification required.` L1 → **L0**
- 体验：均 4.16 词/行、最长 10、0 碎片行、裸尾 2 条（与 S12 相同：`who stayed behind` 语义锚点、`in May.` 词表大小写误判）

## 四、结项

- 用户裁决：**取消 240 条金标语料库建设**（不写审核脚本、不做人工批量标注）；个人阅读工具，非学术项目。
- 剩余事项状态：
  - 金标扩容/打分器：**关闭**（用户裁决）
  - 解析层 G2/G4/G6：**已修复**（本轮）
  - `en_core_web_md/trf` 模型升级：**暂不启用**（轻量规则已补通三类；保留为后续可选杠杆）
  - 重载后探活竞态：保留为已知限制（默认规则态 + 异步升级，不阻塞启动）
- 结论：**算法调优结束，进入日常使用阶段**。

## 五、不改语料库时，还能继续发挥 spaCy 意群切分的杠杆（按性价比）

1. **把 spaCy 已有信号吃干净**（零成本）：`sent.root` / `token.morph`（VerbForm=Fin）/ `subtree` / `children` 结构角色（本轮正是补 `root` 信号）；后续可把 `doc.noun_chunks`、`sent.root` 比较结构（`than` 比较从句）接入。
2. **决策层：锚点固定的节奏优化**（中成本）：当前是「语义锚点固定 + 贪心版式补断」；可在锚点固定下做局部搜索/DP 优化行长与行尾质量（避免贪心造成 1-2 词碎片行或裸尾），不改语义层级，只改版式断点。
3. **模型升级 A/B**（需下载）：当前仅装 `en_core_web_sm`；若实践里遇到 sm 解析失败，可另起端口跑 `en_core_web_md`（≈40MB）做 A/B，对比真机逐行差异后再决定是否切换。
4. **运行态参数自适应**（/config 已接通）：`layoutTargetWords`（当前 6）、`senseThreshold`（0.45）、`score` 权重可热更新；可按文体（外刊长句 vs 对话短句）调整节奏目标，无需改代码。
5. **体验层**（非算法但影响阅读）：缩进渲染、块高亮、点击折叠、prefetch 缓存与 30s 探活 TTL；本轮真机 123 行切块已稳定。
6. **回归护栏**：继续用现有 61 条金标 + 8 类探针 + CDP 同语料快照作为日常回归，不再扩库。

## 六、证据

| 文件 | 内容 |
|---|---|
| `temp/s13-eight-probe.mjs` | 8 类例句真实链路探针 |
| `temp/s13-gold-metrics.mjs` | 61 条金标召回/层级/阶梯污染 |
| `temp/s13-cdp-visual-force.json` | 真机 123 行采集 |
| `temp/s13-cdp-compare.mjs` | DOM vs 离线 121/121 对照 |
| `temp/s11-cdp-pollution.mjs` | 阶梯污染 0 |
| `temp/gate/fast-20270101-205601.log` / `full-20270101-205602.log` / `deploy-20270101-205644.log` | 门禁日志 |
| `temp/backup_S13/` | 改动前 server.py / vstf.ts 备份 |
| `temp/backup_deploy_20270101-205644/` | 部署前线上 main.js 备份 |
