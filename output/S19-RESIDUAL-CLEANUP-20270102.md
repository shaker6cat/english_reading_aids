# S19 · S18 残留清理：软成本规划 + 服务端信号依存化（2027-01-02）

## 目标（用户指令「把残留的也做了」）

S18 结项时登记的两类残留，一次性做完并逐项验证：

1. **客户端**：`spanWords > max` 抑制 + `maxWordsPerChunk` 硬窗口→软成本（S15 审计遗留，「词数不猜语法」的最后一块）。
2. **服务端**：`of`-only 原子块泛化、`CLAUSE_VERB_TAGS` tag 白名单、`_RELATIVE_WORDS` 词表兜底——逐项双端口对照验证。

## 方法

- 双端口：S18 版 server.py 跑 8766（temp/backup_S19），新代码跑 8765；`temp/s19-eval.mjs` 统一评估
  （金标召回/层级/AUC + 测试.md + 26年真题.md 逐行落盘）；逐行 diff 归因。
- 客户端改动用 bundle 重建 + 同一口径评估 + `temp/s19-probe.mjs` 页面内探针归因。
- 门禁 fast/full/deploy + CDP 真机（整窗重载 + 视口前缀逐行比对）。

## 服务端三项结果

| 项 | 判据变化 | 结果 |
|---|---|---|
| `CLAUSE_VERB_TAGS` → morph | `VerbForm=Fin` 取代 {VB,VBD,VBP,VBZ}；`_is_clause_verb` 兜底与 `is_verb_anchor` 两处。VB=Inf（to 不定式/助动词后原形）不再立候选 | **采纳**。金标 60/61、13/13 不回退；**AUC 0.8786→0.8876**；非限定 xcomp 边界归位（`was required / to propose whatever / might contribute / to make...` L1/L2/L3、`They've helped / pull...`）；26年真题裸尾 8→7 |
| `_RELATIVE_WORDS`/`_SUBORDINATING_WORDS` → 信号 | `dep=mark`（全部从属连词）+ tag WDT/WP/WP$/WRB（全部关系代词/wh- 副词）；两处调用点（_spine_verbs、_assign_v3） | **采纳**。对三份语料**零行为变化**（探针实证 sm 的 PronType=Rel 不可靠，tag+dep 信号完全覆盖词表在语料上的作用） |
| `of`-only 原子块泛化 | 任意 prep+pobj（with/from/in…）都保护 NOUN 子树 | **泛化后回退**。金标虽不回退，但 over6 上升（测试.md 4→5、26年真题 12→15）、AUC −0.0007，且出现主谓分家（`every blast / shook spices from the rocks`）——with/from 类 PP 边界本身是合法意群交界。of 短语是名词性所属/部分结构，其他介词是可独立成行的修饰语；保留 of-only 有实证支撑（依据已写入 `_noun_atoms` docstring，非隐藏硬编码） |

## 客户端软成本（S19 核心）

`src/lib/vstf.ts`（v3 结构路径，规则引擎路径不动）：

- `pick()` 重写：`score = rank − SOFT_MAX_LAMBDA·max(0, idx−target)`，整个 `[cursor+min, to−min]` 一次搜索；
  三段式硬窗口（target → target+SLACK → to−min）与分阶段兜底取消。λ 实测 0.15/0.3/0.45 三档，
  取 **0.3**（λ=0.45 使 26年真题 longest 恶化到 13）。
- 分数下限 `SOFT_MIN_SCORE=0.12`：弱边界不达标不选（宁可超长）；兜底只在**非 leftBad** 授权位置里选最高分
  ——leftBad 候选不兜底，裸尾让位给超长行。兜底通道放开「被抑制」候选（外层成分 span 偶尔覆盖整段，
  回避它们只剩远端候选，实测 12 词长行）。
- 修 `bestScore` 初始化 −1→`-Infinity`（−1 充当隐式下限，λ=0.3 时负分兜底候选被静默吞掉，max=3 下产生 11 词长行）。
- 成分完整优先判据：`spanWords <= max`（词数是版式偏好）→ 结构判据「服务端真 subtree + 外层非从句级」
  （pp/coord/chunk/punct/trunk 内部不可拆；从句级 relcl/acl/advcl/ccomp/xcomp/mark 允许内部补断）。
- `total <= max return []` 早退对 structured 路径移除：短句内部有清晰从句/主干边界也断行。

## 附带修复（真机对照抓出）

**`normalizeCandidates` 丢失 `leftBad`**：S18 给 v3 契约加了 leftBad 字段，但运行时防御性规整
（HttpBreakProvider.requestCandidates）没透传它——线上插件一直在用客户端词表回落 isBadLineEnd，
服务端依存判断从未真正到达规划器。S18 真机只验了 66 行视口前缀，恰好没踩到两端判据分歧的句子
（如 `it` 服务端判 expl 不可收尾、客户端词表没有它），本轮 181 行前缀比对立刻暴露。
已修复透传；**此后真机 181/181 逐行一致**（比 S18 的 66/66 强一倍以上）。

## 验证

| 指标 | S18 基线 | S19 | 说明 |
|---|---|---|---|
| 金标召回 | 60/61 | 60/61 | 不回退 |
| 层级一致 | 13/13 | 13/13 | 不回退 |
| score AUC | 0.8786 | **0.8876** | morph 化贡献 |
| 金标语料 longest / 碎片 / 裸尾 | ≤8 / 0 / 0 | 7 / 0 / 0 | 门禁全过 |
| 测试.md | 216 行、裸尾 3、over6 4、longest 8 | **214 行、裸尾 2、over6 8、longest 10** | 裸尾 `to be removed but` 消除；7-9 词行增加属软成本设计取舍 |
| 26年真题.md | 413 行、裸尾 8、over6 12 | 418 行、裸尾 6、over6 18、longest 10 | 裸尾 `his mandate was to "` 消除 |
| 门禁 | 27/1070 PASS | **27/1070 PASS**（fast/full/deploy 三态） | |
| CDP 真机 | 前缀 66/66 | **181/181**、padding=level×16 全对、engine=service | leftBad 修复后 |

残留 >8 词长行（测试.md 2 处：`To every room there was an open and secret passage;` 11 词——expl/aux 全 leftBad 拒兜底；
`which entered a dark cleft of the mountain` 9 词——atom 封尾）与 26年真题 4 处（ents/atom 封尾同类），
均为「宁可超长不裸尾」的设计取舍，已登记。

## 行数分布说明

软成本预期「行数下降、行长放宽」。实测测试.md 216→214、26年真题 413→418，
下降幅度远小于 S15 估的 ~170：因为 sense 锚点（≥0.45）先行占位的机制没变，
软成本只影响窗口补断的选点。裸尾与弱边界硬切的减少是真收益；行长放宽集中在 7-9 词。

## 文件

- `src/lib/vstf.ts`：软成本规划器 + normalizeCandidates leftBad 透传
- `tools/vstf-service/server.py`：morph 判据 + 词表移除 + of-only 实证记录
- `tools/vstf-service/README.md`：信号说明更新
- 证据：`temp/s19-eval.mjs`、`temp/s19-probe.mjs`、`temp/s19-lines-876{5,6}-*.txt`、
  `temp/s19-oldsvc/`（S18 双端口基线）、`temp/s19-cdp-testmd.json`、`temp/s19-cdp-visual.json`、
  `temp/gate/full-20270102-002832.log`、`temp/gate/deploy-20270102-002651.log`
