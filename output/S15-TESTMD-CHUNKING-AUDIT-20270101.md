# 测试.md（Rasselas 开篇）意群切分体检（2027-01-01，S14 服务端 + 插件线上构建）

## 结论摘要

用线上插件（服务引擎，min 2 / max 6，main.js sha256 `3f5d60f3…` 与仓库构建一致）实跑 9 段 / 24 句 / 880 词，
**CDP 真机 214 行、DOM 与离线复算 214/214 逐行一致、padding = level×16 全部正确**。
无 1 词碎片、无跨句粘连、无原子块被拆。仍存在 3 类可定位的问题：

- **行尾裸功能词 5 处**（2.3%）：`and`×2、`those`×2、`but`×1；其中 2 处根因是**主干硬锚点落在并列谓语动词上**（应为连词 `and`），属服务端可修。
- **超过 6 词的行 4 处**（7–8 词，占 1.9%）：全部是 `atoms`（名词块/句法）封住了行内唯一合法边界，无候选可选，属设计权衡。
- **层级错位 9 处**：`介词 + 关系代词`（`by which / of which / in which / on whom / for whom / to whom / in whose`）的候选被记成 `pp/punct + inherit`，
  丢失 relcl 从句锚点并继承上一行层级；另有多处由 `en_core_web_sm` 的 ROOT 误判引起（本文件是 18 世纪圆周句，模型弱项）。

整体判断：**主干（L0）、从句（L1/L2）、原子块、行长四项硬指标全部守住**；
残留问题集中在「功能词行尾」与「介词+关系词从句」，其中前者的 2 处与后者的 9 处有明确的规则级修法（见 §四）。

## 一、客观指标

| 指标 | 值 |
|---|---|
| 段落 / 句子 / 词 / 行 | 9 / 24 / 880 / 214（36.7 词/句，8.9 行/句） |
| 行均词数 / 最长行 | 4.11 / **8 词** |
| 超 6 词行 | 4 行（1.9%）：7,7,7,8 词 |
| 1 词行 | 0 |
| 行尾裸功能词 | **5 行（2.3%）**：`and`(2) `those`(2) `but`(1) |
| 断点类型 | sense 98 / layout 107 / other 0（layout 占 52%，圆周句固有：结构锚点稀疏处靠版式补断） |
| 层级分布 | L0 100 / L1 100 / L2 14 / L3 0 |
| 版式断点抬升层级 / 污染 | 0 / 0 |
| 真机 CDP | engine=service，214 行，DOM↔离线 214/214，padding 全部 = level×16，0 运行时异常 |

## 二、好的部分（抽样）

- 原子块保护生效：`to the history / of Rasselas, Prince of Abyssinia.`（同位语未拆）、`According to the custom`、`all the necessaries of life`、`the sound of music`。
- 语义锚点成立且层级合理：`which has descended from age to age` → L1；`till the order of succession / should call him / to the throne.` → L1；
  `that no man, / without the help of engines, / could open or shut them.` → L1；`as if Suspicion herself / had dictated the plan.` → L1。
- L0 主干回位：`Rasselas was confined / in a private palace, / with the other sons and daughters / of Abyssinian royalty,` 全 L0；`attend to the history` L0。
- 并列分句独立成行且回 L0：`and the mouth` / `every blast shook spices` / `the musicians` / `and the dancers` / `Such was the appearance of security`。
- 句末无悬挂标点、无上一段尾词粘到下一段（9 段各自独立成行）。

## 三、问题清单（按严重度）

### 1. 行尾裸功能词（5 处，2.3%）

| # | 行 | 断点候选 | 根因 |
|---|---|---|---|
| 1 | 段5 `with verdure and fertility, and` | `formed` root/trunk **hard**（score 0.62） | sm 把并列谓语 `formed` 判成 ROOT；`_spine_verbs` / `dep=='ROOT'` 在动词处立硬锚点，1 词外的 `and`(0.41) 无硬身份，被 `finalizeBreaks` 近邻合并吞掉 → 连词落行尾 |
| 2 | 段5 `on the northern side, and` | `fell` root/trunk **hard**（score 0.62） | 同上（`entered` 与 `fell` 并列，ROOT 落在 `fell`） |
| 3 | 段7 `and as those` | `on` prep（0.49，前词 `those` 降权） | `;` 后 `and` 为硬断点（983），1 词后的 `as`(mark 0.82 从句锚点) 被硬锚点吞掉；下一合法候选只有 `on` |
| 4 | 段8 `of those` | `for` prep（0.47，降权） | `of those for whom...` 中 `for` 前词是禁词 `those`，唯一候选被降权后仍被迫选中 |
| 5 | 段9 `to be removed but` | `in` prep（0.49，降权） | 同上：`...never to be removed but / in the utmost...`，窗口内无替代候选 |

### 2. 超 6 词行（4 处，1.9%）

| 行 | 词数 | 被封住的行内边界 |
|---|---|---|
| 段4 `forged by the artificers of ancient days,` | 7 | atom `the artificers of ancient days`（5 词）→ `of` 处不可断 |
| 段5 `which entered a dark cleft of the mountain` | 8 | atom `a dark cleft of the mountain`（5 词）+ 规则④「动词直接宾语 NP 起点不立候选」（`entered` 的 dobj）→ 中间零候选 |
| 段7 `to fill up the vacancies of attention,` | 7 | atom `the vacancies of attention`（4 词）→ `of` 不可断 |
| 段9 `in which a long race of monarchs` | 7 | atom `a long race of monarchs`（5 词）+ 介词+关系词未成从句（见下）→ `of` 不可断 |

都是「不比 6 词长多少，但内部没有授权边界」；若要硬性 ≤6，只能弱化 `dobj` NP 起点禁令（风险：`and pursue / with eagerness...` 类动词-宾语劈开变多）。

### 3. 层级错位 / 语义锚点丢失

**3a. 介词 + 关系代词（9 处，服务端可修）**

候选 offset 落在介词上（`by which` / `of which` / `in which` / `on whom` / `for whom` / `to whom` / `in whose`），
该 offset 先被 PP 候选（或 `punct`）占用，随后关系代词 `which/whom/whose` 的 `relcl` 候选因 `seen_offsets` 去重被丢弃；
`_assign_v3` 按 offset 反查只能拿到介词，于是 `kind=pp / role=inherit`：

| 位置 | 候选现状 | 后果 |
|---|---|---|
| 段2 50 `in whose dominions` | pp / inherit / lv1 | 从句不抬级、无 sense 锚点，`the father of waters` 等全 L0 |
| 段4 194 `of which the summits` | punct / inherit / lv2 | 行 L1（继承）、`overhang...` 又被错立 trunk 拉回 L0 |
| 段4 259 `by which it could be entered` | pp / inherit / lv1 | 行变 L0（应 L1 relcl） |
| 段4 327 `of which it had long been disputed` | punct / inherit / lv2 | 行 L1（继承上一行），无独立锚点 |
| 段7 735 `to which those only were admitted` | punct / inherit / lv2 | 行 L1 属继承，非自身的从句层级 |
| 段7 921 `to whom it was new` | pp / inherit / lv2 | 行 L0（应 L1） |
| 段7 996 `on whom the iron gate had once closed` | pp / inherit / lv3（+前词 those 裸尾） | 行 L1 |
| 段8 206 `for whom they were designed.` | pp / inherit / lv2 | 行继承上行的 L1 |
| 段9 453 `in which a long race of monarchs` | punct / inherit / lv1 | 行变 L0（应 L1） |

修法：候选在 `start=_block_start(tok)` 与 `seen_offsets` 冲突时，若 `tok.dep ∈ {relcl, acl, advcl, ccomp, xcomp, csubj}`（含 `pied-piping` 的
prep + which/whom/whose），应**升级该 offset 已有候选**为从句锚点（`dep` 取关系词 dep，签名取关系词及其子树，层级/角色按 clause），
或让 `_assign_v3` 在 offset 处反查「块起点 == offset 的关系词」而非只取 offset 上的介词。

**3b. sm 的 ROOT 误判（模型能力边界，规则难稳定修）**

| 位置 | sm 解析事实 | 表现 |
|---|---|---|
| 段6 句1 `The sides of the mountains were covered with trees, the banks... were diversified...` | ROOT=`shook`；`covered: ccomp: diversified`、`diversified: ccomp: shook` | 主句 `were covered with trees,` 被当 ccomp → **L1**（应 L0）；同句 `were diversified with flowers;` 也 L1 |
| 段2 `in whose dominions ... begins his course—whose bounty pours...` | ROOT=`was`；`pours: relcl: course` | `_spine_verbs` 的「最后一个限定动词」兜底把 relcl 谓语 `pours` 立成 trunk 硬锚点 → `whose bounty` L2 后紧跟 `pours...` **L0** |
| 段4 `of which the summits overhang the middle part.` | ROOT=`was`，`overhang` 被 sm 归入 relcl 链 | 被立 trunk → `overhang the middle part.` **L0**（中途从 L1 掉回 L0） |
| 段7 `Such was the appearance ... which this retirement afforded, that they to whom it was new always desired...` | ROOT=`was`；`afforded: relcl: security`；`desired: ccomp: was` | `which this retirement` L1 → `afforded, that they` **L0** → `to whom it` L0 → `was new always desired` L0 → `that it might be perpetual;` L1，层级来回跳 |

**3c. `_spine_verbs` 兜底在 ROOT 正常时仍触发（服务端可修，1 处）**

段2 的 `pours`（relcl 谓语）被脊柱兜底立为 trunk，就是 `root` 本身是合格限定谓语（`was`）时兜底仍执行的结果。
修法：给兜底加前置条件 `if root is None or not _is_clause_verb(root)`（段1 `ROOT='Ye'` 的兜底不受影响，因为 `Ye` 不是 `_is_clause_verb`）。

### 4. 句子层面「结构切碎」但属设计范围（记录，不列为 bug）

- 段1 `and pursue / with eagerness the phantoms of hope;`、段7 `the musicians / exerted the power of harmony,`：2 词行来自 max=6 窗口与结构锚点并存。
- 段1 `that age / will perform the promises of youth,`：atom `that age`（2 词）切在主语与谓语之间。
- 段4 `of which the summits / overhang`、段9 `and as those / on whom the iron gate / had once closed / were never suffered to return,`：圆周句的嵌套介词链。
- 段7 `and delight`（2 词）为 `Such was the appearance of security and delight` 的中断（`and` 是 CCONJ 候选 0.30，layout 继承）。

## 四、建议的修复顺序（未改代码，待确认）

1. **P1 服务端**：`介词+关系词` 冲突时把候选升级为从句锚点（9 处，预计消除 `by which`/`in which` 类层级错位与 1 处 `on whom` 裸尾诱因）。
2. **P1 服务端**：trunk/硬锚点落在 `, and/but` 后的并列谓语动词时，锚点左移到连词（2 处，消除 `and` 行尾）。
3. **P2 服务端**：`_spine_verbs` 兜底仅在 ROOT 不是合格谓语时执行（修 `pours` 型 trunk 误立；需回归金标 60/61 确认）。
4. **P2 客户端规划**：行尾禁词降权候选（rank≤0.1）若成为窗口唯一选择，允许左移到该禁词本身（`but in the utmost` → `but` 领起新行；`as those on whom` → 同类），
   可消掉 3/5 处裸尾；需回归真机 123 行与门禁。
5. **P3 模型侧**：`en_core_web_sm` 在 18 世纪圆周句上的 ROOT/ccomp 误判（3b）属模型能力边界；可评估 `en_core_web_md/trf` A/B（改动面大，不在本轮）。

## 五、证据

- 离线诊断报告（逐段候选/断点/切行）：`temp/s15-testmd-report.txt`
- 离线行表：`temp/s15-testmd-lines.json`；诊断脚本：`temp/s15-testmd.mjs`、`temp/s15-case.mjs`、`temp/s15-diag.mjs`、`temp/s15-patterns.mjs`
- 真机采集：`temp/s15-cdp-testmd.mjs` → `temp/s15-cdp-testmd.json`（214 行，与离线 214/214 一致，padding 全对）
- 服务端/客户端版本：`tools/vstf-service/server.py`（提交 `5e7fd3c`）、线上 `main.js` sha256 `3f5d60f33ccd4b31a3d2415c6418a2bd7ac67a246682751ac4139dc494468b92`（与仓库试构建一致）
