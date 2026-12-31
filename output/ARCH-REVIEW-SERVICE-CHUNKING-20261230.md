# 服务模式（spaCy）意群切分算法不合格 —— 架构根因审查报告

- 日期：2026-12-30
- 对象：`english_reading` F3 意群断句 / `HttpBreakProvider` + `tools/vstf-service`
- 方法：CDP（9222）只读采集运行态 + 真实 `/candidates` 离线复算 + `gate.sh full` + 源码逐行审查 + 项目文档交叉核验
- 语料：`english-reading-visual-test.md`（7 个语法压力小节，与用户截图一致）
- 结论级别：**架构性缺陷（主因），非调参问题、非单纯模型能力问题**

---

## 零、一句话结论

**是的，"服务模式"的设计架构有根本问题：服务端把 spaCy 算出来的句法结构压缩成「候选 offset 白名单 + 一个被丢弃的 level 字段」，断行决策全部让给插件侧与规则引擎共用的「词数窗口贪心吸附」。结果是 spaCy 只决定「哪里允许断」，真正决定「断在哪里」的仍然是 6 词窗口；服务端最值钱的层级信息在传输边界处被主动放弃。这不是精度不佳，是信息在架构边界被丢掉了。**

用户截图第一节（"预期出现 level 3"）里 spaCy **已经把三层嵌套定语从句全部识别正确**（who/L1、that/L2、which/L3 候选齐备），但插件侧把它们全废掉了。这一条即可排除"模型不行"作为主因。

---

## 一、实际生效链路（CDP 实证）

CDP 读运行态（`temp/arch-cdp-audit.mjs`）：

| 项 | 值 |
|---|---|
| `plugin.chunkEngine` / `provider.id` | `service` / `service` |
| `settings.chunk` | `max=6, min=2, gap=0.8em, engine=rule` |
| `data.json` 的 `chunk.engine` | `rule`（**死字段，源码零消费点**） |
| 状态栏 | `阅读增强: custom（F5+F4）｜引擎：服务` |
| 活动笔记 | `english-reading-visual-test.md`（679 词） |
| DOM 切块行 | 37 行（虚拟滚动部分渲染） |

引擎由 `src/main.ts` 的 `detectChunkEngine()` 探活决定，`chunk.engine` 配置不参与判定（`output/CONFIG-RUNTIME-VS-DISK-20261230.md` 已登记）。

真实生产链路：

```
Reading View 段落文本
  → applyChunkAsync (features/chunk.ts:227) 快照整篇块文本
  → HttpBreakProvider.prefetch/sync (lib/vstf.ts:1115/1156)
  → POST /candidates  →  spaCy 依存分析 → {candidates:[offset,level,dep,token,hard,root], atoms}
  → planVstfLines(text, settings, candidates, atoms)   ← 断行决策全在这里
       ├─ buildCandidateMarkers  : 只读 dep → marker 分档
       ├─ buildHardOffsets       : 只读 hard
       ├─ buildDepMarkers        : 只读 dep
       ├─ planChunkBreaks / planSentenceBreaks : 词数窗口贪心吸附
       └─ deriveLevels           : 行首词表 + 单调栈深重算层级（level 字段不参与）
  → linesFromBreaks → splitBlockIntoLines → DOM .rdx-vstf-line[data-rdx-vstf-level]
```

CDP 抓到的第一节 15 行与离线真实链路复算结果**逐行一致**，确认诊断对象就是用户屏幕上看到的产物。

---

## 二、四条根因（按权重排序）

### 根因 1（主因）：候选被降级为白名单，词数窗口才是决策者

`lib/vstf.ts:639-714` `claimSegment` 的评分：

```js
const score = Math.abs(idx - target) * 2 + penalties[c];
// target = cursor + maxWordsPerChunk (=6)
// penalties: nest=0, punct=1, coordinator=2, prep=3, plain=4
```

语法优先级全档只有 0–4 分，而距离项每差 1 词就是 2 分。**语法信号最多只能抵消 2 词的距离差**；只要同档候选靠得更近，真正的从句起点必输。

第一节第一句实测窗口明细（`temp/arch-signal-audit.json`）：

| 窗口 | 候选 | dep | 服务端 level | 距离 | penalty | score | 结果 |
|---|---|---|---|---:|---:|---:|---|
| cursor=0, target=6 | **that**(词6) | relcl | 2 | 0 | 0 | **0** | ★选中 |
| | who(词2) | relcl | 1 | 4 | 0 | 8 | 丢弃（第一层关系从句被吞） |
| | led(词3) | plain | 1 | 3 | 4 | 10 | 丢弃 |
| cursor=6, target=12 | **metabolism**(词12) | ccomp→nest | 3 | 0 | 0 | **0** | ★选中 |
| | which(词10) | relcl | 3 | 2 | 0 | 4 | 丢弃（第三层关系从句被劈开） |
| | regulates(词11) | plain | 3 | 1 | 4 | 6 | 丢弃 |

`metabolism` 能赢，还因为 `DEP_NEST` 把 `ccomp` 映射成 `nest` 拿到最高优先级 0（`vstf.ts:203-205`）——一个从句**内部宾语**与真正的从句引导词同权，且更靠近窗口右界。

最终产物 vs 语言学正确切分：

```
实际（CDP / 真实链路）              正确意群（spaCy 候选已给出）
L0 The scientist who led the team     L0 The scientist
L1 that discovered ... which ...      L1 who led the team
L2 metabolism published her findings. L2 that discovered the enzyme
                                      L3 which regulates metabolism
                                      L0 published her findings.（主干）
```

第二句 `The company which owns the factory / that produces the chips that power / these devices announced layoffs.` 完全同构同因。**服务模式相对规则引擎只多了一个"允许断的位置集合"，本质仍是窗口切分**——这正是 `tools/vstf-service/README.md:22` 写明的设计目标「两引擎共用同一套吸附逻辑，换引擎不改变版式口径」所付出的代价。

量化（`temp/arch-signal-audit.json`，7 节全量）：

- 强语法候选（relcl/acl/advcl/mark/ccomp/xcomp/csubj）**39 个只用了 25 个，召回 64.1%**
- `relcl` 17 个用 10 个；`acl` 7 个用 2 个；`conj` 7 个用 0 个
- 实际断点大量来自 `plain`(16) / `prep`(31) / `punct`(8) 等弱信号

### 根因 2（主因）：服务端 `level` 零消费，改用"单调栈深"重算

- `ServiceCandidate.level` 注释即写明「**仅作诊断**」（`vstf.ts:344`）；`normalizeCandidates` 解析裁剪后，`buildCandidateMarkers` / `buildHardOffsets` / `buildDepMarkers` 均不读取它，全仓库无消费点。
- 最终层级由 `deriveLevels`（`vstf.ts:935-991`）用 `markerAt` 行首词查表 + `depth` 单调递增推导：只有 `sentence` / `trunk` 能把 depth 归零，从句结束后**不会回落**。
- 服务端 `level` 是「token 到 ROOT 路径上缩进型依存边数」（`server.py:227-254`），可升可降的真实嵌套深度。两者根本不是同一个量。

实测（`temp/arch-diagnosis.json`）：

| 指标 | 值 |
|---|---|
| 实际断点 | 97 |
| 落在服务候选上的断点 | 86 |
| 服务端 level 与最终 level **一致** | 30 |
| **不一致** | **56（65.1%）** |
| 服务端 level 分布 L0/L1/L2/L3 | 26 / 37 / 21 / 2 |
| 最终 level 分布 | 35 / 31 / 14 / **17** |

服务端几乎不给 L3，插件却造出 17 个 L3——是「栈深累加封顶 3」凑出来的，不是嵌套深度。典型表现：

- 第四节 `would be expanded` 之后连着 6 行全部 L3（`L3 to include... / L3 that had previously... / L3 without any... / L3 from the central office.`），从句早已结束，层级不回落；
- 第一节截图里"预期 level 3"确实出现了 L3，但落在 `that the warming water temperatures` 等位置，而真正该是 L3 的 `which regulates metabolism` 被压成 L2；`were the most likely cause` 又因 `root` 锚点突然掉回 L0。

### 根因 3（次因）：服务端契约维度不足 + 小模型误差

`/candidates` 只输出「候选点 + level + dep + hard + root + atoms」，**没有输出成分区间（子树 span）、断点强度、成分类型、主干层级**。插件侧因此无从知道 `which regulates metabolism` 是一个完整从句，只能靠词数猜。这是接口契约层面的信息缺口。

同时 `en_core_web_sm` 在中心嵌套长句上确有误差（Python 直连复核）：

```
The(0)/det  scientist(4)/ROOT[NN]  who(14)/nsubj→led  led(18)/relcl→scientist
that(31)/nsubj→discovered  discovered(36)/relcl→team
which(58)/nsubj→regulates  regulates(64)/relcl→enzyme
metabolism(74)/nsubj→published  published(85)/ccomp→regulates   ← 主句谓语被判成从句补足语
```

`ROOT` 给了名词 `scientist`。服务端为此写了兜底 `is_root = dep=='ROOT' or (句读标点 + 限定动词)`（`server.py:293`），但 `published` 前无句读标点 → 主干未被识别；而 `were`（`, were ...` 前有逗号）被正确标 `root/L0/H/R`。所以第一节 `published her findings.` 被埋在 L2 行里，属模型误差 + 兜底覆盖不足。**这是次要因素**：即使把 `published` 标成 root，根因 1/2 仍会毁掉 `who` / `which` 两个从句边界。

`server.py` 里大量针对 `测试.md`（Rasselas 18 世纪散文）实测语料的补丁（`PARTICIPIAL_TAGS`、`CUT_PUNCT`、`HARD_PUNCT`、`ATOM_MAX_CHARS=30`、三处兜底锚点、`_shift_off` 助动词左移…）也说明服务端是在用启发式补丁弥补小模型与契约的信息缺失，而非结构化解决。

### 根因 4（验证体系）：门禁全绿但无外部真值，评估报告链路失真

- `./scripts/gate.sh full` 实测 **PASS：25 用例 / 1045 断言 / 0 FAIL**，同时逐条回显 A1 / V1 / F3-SNAP-OVERFLOW 三条"仍复现"缺陷。**测试通过 ≠ 算法正确**。
- `test/cases/f3-break-snapshot-test.mjs` 的冻结快照由 `temp/gen-break-snapshot.mjs` **从实现输出生成并回填**（文件头："勿手改数字"），且走的是规则引擎 `planVstfLines(text, settings)`；"嵌套定语从句链"第一句的错误切分（n=2, lines=3, levels=1,2）被冻结为期望值。
- `temp/manual-expect.mjs` 的 14 条"人工手写期望"是按**同一套算法口径**在纸上推演的，不是语言学金标（文件头自述）。
- `output/F3-ALGORITHM-EVALUATION-20261230.md` 的"服务 2/6 达标、可交付"结论**不对应生产链路**：`temp/f3eval/eval.mjs` 的 service 分支把 `provider.sync()` 返回的最终断点 `breaks` 当作 candidates 再喂给 `planVstfLines` 跑第二次吸附，且 `VstfBreak` 没有 `dep` 字段 → dep/hard 全丢。实测该链路与生产链路在第一节就有 3 行层级不同（`temp/arch-diagnose.log`）。
- 评估语料是 `测试.md`（Rasselas）与 16 句快照，**不是** `english-reading-visual-test.md` 的嵌套/介词/从句压力语料，所以"达标"结论外推不到用户截图场景。
- `output/THIRD-PARTY-REVIEW-20261230.md:220` 已有同向裁决：「离线 PASS 不可作为交付依据」。

---

## 三、判定：是不是"服务模式的设计架构"有问题

| 问题 | 判定 |
|---|---|
| `chunk.engine` 死字段、引擎靠探活自动切换 | 配置语义混乱，但**不是**切分精度问题（`CONFIG-RUNTIME-VS-DISK` 已登记） |
| 服务端只给候选、断行决策全在插件侧 | **是架构根因**：句法结构在 API 边界被压成白名单 |
| 两引擎共用词数窗口吸附（"换引擎不改版式口径"） | **是架构根因**：把服务模式锁死在规则引擎的能力上限 |
| 服务端 `level` 仅作诊断、层级由单调栈深重算 | **是架构根因**：可回落真实嵌套深度 → 只增不减的栈深 |
| `en_core_web_sm` 在中心嵌套长句上的 ROOT 误判 | 次因（模型/兜底），非主因 |
| 门禁与评估报告未覆盖压力语料、链路失真 | 放大器：让问题长期"全绿"地存在 |

**架构判断**：`tools/vstf-service/README.md` 定义的职责边界（服务端只做依存分析给候选、插件侧统一吸附）在"保证两引擎版式口径一致"这个目标下是自洽的，但它与"服务模式要提升意群切分精度"这个产品目标**直接冲突**。为了口径一致，架构主动丢弃了服务模式唯一能超越规则引擎的信息（真实层级、成分区间、主干结构）。所以服务模式至今只是"带 spaCy 白名单的规则引擎"。

---

## 四、修复方向（按投入产出比）

**P0 — 让句法结构真正参与决策（改架构，不改模型）**
1. `/candidates` 增加**成分区间与断点强度**：每个候选附 `span:[start,end)`（子树/从句完整范围）、`kind`（clause/pp/coord/trunk）、`strength`。插件侧据此做"成分完整优先"的断行，词数窗口退化为**约束**而非**目标函数**。
2. 废止 `|idx-target|*2 + penalty` 的主导地位：改为「先按成分完整性切块，再在超过 max 的成分内部按强度降级找断点」；`plain`/`ccomp` 不得与 `relcl` 同权。
3. 服务端 `level` 恢复为权威层级（或由 span 嵌套关系重算），`deriveLevels` 的单调栈深降级为规则引擎专用兜底；层级必须能随成分结束回落。

**P1 — 补主干识别**
4. `is_root` 增加"无句读标点的主句谓语"判据（如依存路径上无 `relcl/advcl` 边且为全句最后一个限定动词），或直接在服务端输出 `sentence spine`（主句主干 token 序列）。

**P1 — 验证体系**
5. 建立**人工金标**：对 `english-reading-visual-test.md` 7 节按语言学标注正确意群边界，用 P/R/F1 而非"快照不漂移"验收；服务与规则两引擎分别在这些金标上跑。
6. 修正 `temp/f3eval/eval.mjs` 的 service 分支（直接用 `/candidates` 走生产链路），并冻结 `english-reading-visual-test.md` 为 T1 语料；`f3-break-snapshot-test` 的快照须区分"回归冻结"与"正确性期望"。

**P2 — 配置与可观测**
7. 删除或接线 `chunk.engine` / `gap` 死字段；状态栏/诊断命令显式输出生效 `min/max/engine/候选数/层级来源`，避免再次凭转述判定。

---

## 五、证据文件

| 文件 | 内容 |
|---|---|
| `temp/arch-cdp-audit.mjs` | CDP 只读采集运行态脚本 |
| `temp/arch-diagnose.mjs` / `.log` / `temp/arch-diagnosis.json` | 三链路（生产/评估/规则）对比 + 层级差异明细 |
| `temp/arch-signal-audit.mjs` / `.log` / `.json` | 语法信号召回率、逐窗口评分明细 |
| `temp/gate/full-20261230-220825.log` | 门禁 1045 断言全绿记录 |
| `output/F3-ALGORITHM-EVALUATION-20261230.md` | 既有"服务达标"结论（口径与链路问题见根因 4） |
| `output/CONFIG-RUNTIME-VS-DISK-20261230.md` | `engine` 死字段与运行态核查 |
| `output/THIRD-PARTY-REVIEW-20261230.md` | "离线 PASS 不可作为交付依据"裁决 |

本轮**未修改** `src/`、`data.json`、笔记正文与线上产物；新增文件仅落在开发目录 `temp/` 与 `output/`。
