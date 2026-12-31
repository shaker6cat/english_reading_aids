# S11 服务模式意群切分完整改进（2026-12-31）

## 阶段汇报

- **阶段**：S11
- **结论**：pass（CDP 真机验收因环境未执行，见下）
- **目标**：把 spaCy 结构特征全部用于判别式选点，消除阶梯污染，建立可反复打磨的评估闭环

## 一、出发点：能力边界实测改变了优化方向

用 61 项人工金标反推模型能力，结论是**解析层不是瓶颈**：

| 维度 | S10 实测 | 判断 |
|---|---|---|
| 金标边界在 `/candidates` 候选里 | 61/61，56 个是真实 `subtree` 起点，5 个主干靠 spine 兜底 | 模型已全部识别 |
| 语言学标注层级 | 13/13 = 100% | 已达标 |
| 版式 | 116 行 / 均 4.2 词 / 最长 7 / 0 碎片 / 1 裸功能词行尾 | 已干净 |
| **选点精确率** | **55.0%（60 命中、49 误断、1 漏），F1 0.706** | 唯一短板 |
| 阶梯污染 | 49 个误断里 21 个带 `level>0`（14 个 pp） | 层级语义用错 |

根因：`_indent_level` 是**沿 head 链的嵌套路径深度**，不是「该行应有的缩进层级」。
介词 `of` 在 `prep → patterns:dobj → studying:relcl` 路径下被算成 L1，
于是纯凑行的版式断点被抬成 L1，污染了阶梯。

判别力分析（170 候选 / 61 正例）显示，最强特征恰恰是**契约没传出来的**：
真成分词数 `sub_len` AUC 0.790、`strength` 0.770、真 subtree 起点 0.716、
依存距离 0.636；而 v2 契约里的近似 `span_words` AUC 0.471（几乎无判别力）。
类别特征更锋利：`kind=clause` 正例率 0.74、`dep=mark` 0.83、`tag=WDT` 0.85，
`kind=plain` 0.04、`dep=ROOT` 0.00 —— 全被压成 5 档 strength 丢掉了。

另用 170 样本 leave-one-block-out 逻辑回归试过训练打分器，AUC 仅 0.650，
**低于单个 `sub_len`**，说明 61 条金标远不够训练模型；本阶段采用结构化先验打分。

## 二、改动

| 文件 | 位置 | 改动 |
|---|---|---|
| `tools/vstf-service/server.py` | docstring / `CONFIG` / `/config` / `/health` | v3 契约说明；版本化配置（打分权重、`senseThreshold`、`layoutTargetWords`）与 `GET/PUT /config`；`CandidatesRequest.overrides` 请求级覆盖；`/health` 暴露 `contract` / `configVersion` |
| 同上 | `Candidate` / `CandidatesResponse` | 新增 `score`（连续 0..1）、`constituent`（真 subtree 区间）、`spanWords`、`levelRole`（clause/trunk/inherit）、`sentences`（`doc.sents`）、`meta`；v2 字段全部保留兼容 |
| 同上 | `_assign_v3`（新增）、`extract_candidates` | 由完整依存树合成连续判别分；真成分区间取「以 offset 为起点的最大成分子树」；关系代词即使被句读分支记成 `kind=punct` 也升级为 `clause` |
| `src/lib/vstf.ts` | `ServiceCandidate` / `VstfBreak` / `normalizeCandidates` | 解析 v3 字段；`VstfBreak.type`（sense/layout） |
| 同上 | `hasServiceV3` / `SERVICE_SENSE_THRESHOLD` / `StructuredCandidate.rank` / `buildStructuredCandidates` / `planStructuredBreaks` | 连续 `rank` 替代 5 档 strength 做选点；成分完整性判定改用真 `constituent`；**语义锚点硬保底**（`rank ≥ 0.45` 的候选先占位） |
| 同上 | `deriveServiceLevels` | 两级断点：sense 采信服务端权威 level；layout 继承上一行 level，不抬升缩进 |
| 同上 | `VstfServiceInfo` / `getVstfServiceInfo` / `probe()` / `requestCandidates` | 消费 `/health` 与 `meta` 的契约版本、模型、配置版本、候选数、句数 |
| `tools/vstf-service/README.md` | 全文 | v3 职责边界、契约字段、两级层级语义、`/config` 与状态说明 |
| `test/cases/f3-service-gold-test.mjs` | 第 4 段 | 断言口径更新为「sense 断点与权威 level 一致率」，新增阶梯污染率 0 断言（12→13） |
| `test/cases/f3-service-v3-test.mjs` | 新增 | 12 条断言：契约状态、v3 字段合法性、`doc.sents` 句界、score 金标 AUC、levelRole 分布、真成分覆盖、语义锚点、召回/层级/体验 |
| `test/manifest.json` | 清单 | 27 用例 / 1070 断言 |

## 三、关键工程判断（有实证，非凭直觉）

1. **不能直接删掉词数硬约束**：`max=1000` 时 `while (to-cursor > max)` 失去触发条件，
   只剩 14 断点、召回 3.3%、最长行 49 词。
2. **纯结构 DP 达不到召回**：网格搜索最好 91.8%（91 断点 / 56 命中），
   因为金标是「每行 3–5 词」的密集意群标注，116 行需要 109 个断点，
   低分金标边界（punct / plain）会被结构分数放弃。
3. **"信息全给" ≠ "决策更准"**：把 115 个真实子树起点全当断点，召回 91.8%（低于 98.4%）
   且多出 16 个碎片行；再加句界与限定动词（185 断点）虽有 96.7% 召回，但 55 个碎片行。
4. 因此最终形态是：**词数节奏退为「呈现目标」，选点决策权完全交给结构分数** ——
   语义锚点先硬保底，窗口只在锚点之间补版式断点；版式断点标 `layout` 且继承层级。

## 四、效果（同一份 7 节压力语料、同一批真实服务候选）

| 指标 | S10 | S11 | 说明 |
|---|---|---|---|
| 契约判别力 AUC | 0.770（5 档 strength） | **0.868**（连续 score） | 金标校准 |
| 阶梯污染（误断中带 level>0） | 21/49 | **0/58（layout）** | 核心修复 |
| 金标边界召回 | 60/61 = 98.4% | 60/61 = 98.4% | 不回退 |
| 语言学标注层级 | 13/13 | 13/13 | 不回退 |
| 第一节截图阶梯 | L0/L1/L2/L3/L0 | L0/L1/L2/L3/L0 | 逐行一致，另修正 `which the local fishermen...` 为 L2 |
| 行长 / 碎片行 / 裸功能词行尾 | 7 / 0 / 1 | **7 / 0 / 0** | 体验改善 |
| 断点数 / 精确率 / F1 | 109 / 0.550 / 0.706 | 109 / 0.551 / 0.706 | 版式节奏决定的密度不变 |
| 门禁 | 26 用例 / 1057 断言 | **27 用例 / 1070 断言** | 全绿 |

精确率数字未提升是**必然且诚实**的：116 行需要 109 个断点，金标只有 61 个语义边界，
其余 48 个必然是版式补断。v3 的价值是把这 48 个从「污染阶梯的错误断行」
变成「不抬升层级的版式断行」，并把选点依据从 5 档查表换成 AUC 0.868 的结构分数。
要提高 P/R 数字只能减少断行（改版式节奏），实证会掉召回。

修复过程中定位并解决的两个具体缺陷：

- 近似 `span` 把 `who stayed behind`（score 0.80）错误抑制 → 改用真 `constituent` 做成分完整性判定；
- 高分从句因行长未超限而进不了选点窗口 → 语义锚点硬保底（`bounds` 分段 + `claimed` 先占位）。
- 逗号后关系代词 `which the local fishermen had reported` 被记成 `punct/inherit`，层级 L2 掉成 L1
  → 服务端按 `RELATIVE_TAGS` / `_RELATIVE_WORDS` 升级为 `clause`（金标层级 11/13 → 13/13）。

## 五、门禁与证据

- `gate.sh fast` PASS（typecheck 0 报错，试构建 377450 字节，external 边界正常）
- `gate.sh full` PASS：**27 用例 / 1070 断言 / 0 FAIL / 37.3s**，日志 `temp/gate/full-20261231-232033.log`
- `gate.sh deploy` PASS：线上 `main.js` **377682 字节**，日志 `temp/gate/deploy-20261231-232226.log`
- `/config` 往返验证：PUT 0.50 → v3.1、PUT 0.45 → v3.2、`overrides` 请求级覆盖生效，重启后还原 v3.0
- `providerSyncEqualsRecalc = true`：`HttpBreakProvider.sync` 生产链路与 `planVstfLines` 独立复算逐断点一致
- 证据目录 `temp/evidence/S11/`：`metrics.json`（全指标）、`breaks.json`（逐断点含 type）、`lines.txt`（116 行逐行）
- 状态消费验证：`getVstfServiceInfo()` 返回 `contract=v3 / configVersion=v3.0 / spacyVersion=3.8.21 / maxLevel=3`

**CDP 真机验收未执行**：本轮环境 Obsidian 未运行、`127.0.0.1:9222` 未监听（服务 8765 正常）。
真机脚本已备好，Obsidian 以 `--remote-debugging-port=9222` 启动后可直接跑：
`node temp/s10-cdp-verify.mjs`（整窗重载）→ `node temp/cdp-force.mjs`（触发 F3 并采集）
→ `node temp/s10-cdp-compare.mjs`（DOM 与离线复算逐行对照）。

## 六、回退与遗留

- 备份 `temp/backup_S11/`（含改动前 `main.js` 375452 字节）；部署回滚命令见 `deploy` 日志。
- 遗留（需用户裁决）：① CDP 真机补验；② 金标从 61 扩到几百条后再评估训练轻量打分器
  （当前 61 条 LR 交叉验证 AUC 仅 0.650）；③ `en_core_web_md/trf` 与自定义从句组件
  （`_spine_verbs` 启发式仍是小模型 ROOT 误判的兜底）；④ `chunk.engine` / `gap` 死字段；
  ⑤ 状态栏显式展示生效口径；⑥ 变更未提交 git。

## 七、下一步建议

按「无数次打磨」的闭环继续：扩金标 → 用 `/config` 扫参数自动出对照表 →
用 `f3-service-v3-test` / `f3-service-gold-test` 守住召回、层级、阶梯污染与体验红线 →
CDP 真机快照回归。每次改动都能看到是判别力、层级还是版式在变好。
