# S18 · 贯彻「把 spaCy 信号翻译成结构约束」——移除客户端词面否决权

**日期**：2027-01-01 深夜
**触发**：用户确认原则："插件不该用词表和词数去猜语法，也不该替模型做决定，而应该把 spaCy
给出的每个信号翻译成结构上正确的约束"，并问当前代码是否贯彻。审计发现 4 处客户端
词面/词数否决项 + 服务端若干残留；用户批准按低风险优先分阶段修复。

## 一、审计结论（修复前）

**已贯彻**：服务端候选生产全部 dep/morph 驱动（S14–S17）；客户端服务模式 rank/level/
levelRole/atoms 全部采信服务端，无重算。

**违反**（服务模式路径）：

| # | 位置 | 问题 |
|---|---|---|
| 1 | `vstf.ts:642` | `OF_MIN_LEFT=5`：`of` 左侧不足 5 词直接删除服务端候选 |
| 2 | `vstf.ts:643` | 客户端 `FIXED_PHRASES` 与服务端 atoms 重复，且含服务端故意排除的 `rather than` |
| 3 | `vstf.ts:654/826` | `NO_LINE_END_WORDS`（约 60 词表）按词形把行尾候选降权 `rank≤0.1` |
| 4 | `vstf.ts:691` | `spanWords > max` → 候选 suppressed（词数当语法代理） |

词表法 vs 依存法的实证差距：S17 修复的 `lived in` 被词表判"行尾非法"（`in` 在表里）——
结构上它恰恰**应该**收尾；反过来词表里**没有** `there`，导致 `A woman says there / have
been...` 的存在句悬挂行尾一直没人管。

## 二、改动

### 阶段 A（零行为变化）
- 删除 `buildStructuredCandidates` 里的 OF_MIN_LEFT 与客户端 FIXED_PHRASES 否决项
  （规则引擎路径的同名规则保留不动）。
- 双 bundle 逐行对照：`测试.md` 214 行、`26年真题.md` 413 行**完全一致**——
  两个否决项在真实文本上本就被服务端 atoms 覆盖，删除是纯原则性修正。

### 阶段 B（词表 → 依存字段）
- 服务端 v3 候选新增 `leftBad`（向后兼容的可选字段）：`_left_bad(_left_word_token(doc, offset))`。
  依存判据 `_LINE_LEAD_DEPS = {det, poss, mark, aux, auxpass, cc, preconj, case, expl}` +
  带补语 prep（悬空 prep **可以**收尾）+ 关系代词领起 relcl（限代词性主语/宾语）+ ROOT 系动词。
- 客户端：v3 契约读 `leftBad`；字段缺失/非 v3 回落词表（规则引擎语义保留）。
  `planStructuredBreaks` 锚点冲突消解同样改读 `leftBadByIndex`。

### 过程中纠正的两处自身错误（对照发现）
1. `prt` 误入 lead 集合：小品词跟在动词后（`went down` / `going up` 收尾正是 S17 要的
   黏合），判行尾非法会把短语动词拆开——已移除，两处回归还原。
2. relcl 主语规则最初不限词性，误伤完整 NP 主语（`the wealthy and the poor listen` 的
   `the wealthy`），产生 2 词孤行——收窄为仅代词性主语/宾语（`pos` 非实词）。

## 三、验证

| 指标 | S17 | S18 |
|---|---|---|
| 金标召回 / 层级 / AUC | 60/61 / 13/13 / 0.8786 | **完全一致** |
| `测试.md`（离线逐行对照） | 214 行 | **完全一致** |
| `26年真题.md`（离线逐行对照） | 413 行 | 413 行，**仅 2 处变化，均为修复** |
| 视觉语料 | 122 行 / bare 0 | 完全一致 |
| 门禁 | 27 用例 / 1070 断言 | **fast + full PASS**；deploy PASS（main.js 379016 字节） |
| CDP 真机 | — | 测试.md 前缀 66/66 逐行一致、padding=level×16 全对、污染 0 |

`26年真题.md` 的 2 处变化都是词表造成的旧缺陷被依存规则修复：
1. `A woman says there / have been fewer street fights` → `A woman says / there have been...`
   （存在句 `there` dep=expl 必须领起从句；词表里没有 there，旧版一直悬挂行尾）。
2. `...particularly those that ignite / under the most dangerous...`（relcl 被压平 L0）→
   `...particularly those / that ignite L2 / under... L2`（词表里的 `those` 误伤 relcl
   锚点；依存判断 `those` 是 appos 可以收尾，锚点恢复）。

## 四、残留（下次可做）

- 客户端 `spanWords > max` 抑制（审计 #4）未动——与"max 硬窗口→软成本"（S15 方案）
  是同一个改造，应一起做，避免两次改变行数分布。
- 服务端 `of`-only 原子块（`server.py:850`）、`CLAUSE_VERB_TAGS` tag 白名单（323/1095）、
  `_RELATIVE_WORDS` 词表兜底（285）——需要"双端口对照 + 金标回归"逐一验证，
  S16 的 NP+PP 泛化回退教训在前，不与本轮混做。
- 规则引擎路径的词表逻辑保留（服务不可用时的兜底，用户已定不需要关注）。
