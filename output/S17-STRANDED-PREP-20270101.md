# S17 · 悬空介词与谓词黏合（stranded adposition gluing）

**日期**：2027-01-01 深夜
**触发**：用户以 `26年真题.md` 段落为样本指出：`the environment these animals lived / in and the experiences`
把 `lived in` 拆开了 —— 行尾的 `in` 应划入 `lived`。要求：不做特判、找通用原因、可泛化。

## 一、定位（对照服务：S16 代码跑在 8766 端口，逐候选比对）

spaCy 对该句的解析（`en_core_web_sm`）：

```
lived   dep=conj  head=get
in      dep=prep  head=lived   kids=[]          ← 关键
and     dep=cc    head=lived
experiences dep=conj head=lived
they    dep=nsubj head=survived
survived dep=relcl head=experiences
```

`in` 是**悬空介词（stranded preposition）**：省略引导词的关系从句
`the environment [(that) these animals lived in]` 中，介词没有自己的补语
（没有 `pobj` 子节点），它是前面小句的**收尾成分**。

而 `server.py` 的「兜底锚点二」对**每一个** `head=VERB/AUX` 的 `prep` 一律立 `pp` 候选
（不检查是否支配补语），客户端 6 词窗口在 `in` 处选中该候选 → 拆成 `...lived` / `in and...`。

## 二、通用原因与原则

**断点候选必须是成分起首。** 依存语法上，一个 token 能领起新成分，当且仅当它开启一个有
自己子树的短语；只「补完」前面成分的 token 不行。违反这一点的候选会在窗口压力下被选中。

三类「谓词完成体」一律不可拆（全部来自依存信号，无词表）：

| 类型 | 依存特征 | 例 |
|---|---|---|
| 悬空介词 | `dep=prep/agent`，无 `pobj/agent/pcomp` 子节点，表层无紧跟 NP | `lived in`、`compiled from`、`drift along` |
| 动词小品词 | `dep=prt` | `went up`、`put down`、`go on` |
| （对照）正常 PP | `prep` 带补语 | `to the environment`、`above the fireplace` |

## 三、实现（只改 `tools/vstf-service/server.py`，客户端零改动）

1. **`_prep_has_complement(tok)`**：介词是否有补语。
   - 依存判据：有 `pobj/agent/pcomp` 子节点；
   - **表层判据（必须）**：紧跟 `DET/ADJ/NOUN/PROPN/PRON/NUM`，或紧跟带补语的介词
     （`out of` / `up to` / `along with` 介词组）。
   - 为什么表层判据不能省：sm 会把 NP 挂错位置 —— 金标 B2 的 `during the early spring
     season months` 里，`months` 被挂到后面的 `before` 下，`during` 反而变成“无补语”。
     只用依存判据会误杀，金标 60→59。只用表层判据足以兜住这类解析噪声。
2. **悬空介词不立候选**：兜底锚点二与 is_syntax 分支都加 `_prep_has_complement` 门。
3. **`动词+悬空附着词` 并入 atoms**（跨度 ≤24 字符、无硬标点、≥2 token）：
   服务端候选与客户端版式兜底（只从授权候选里选）都碰不到其内部。

## 四、验证（旧版服务跑 8766 端口，逐行 LCS 对照）

| 指标 | S16（基线） | S17 |
|---|---|---|
| 金标召回 / 层级 | 60/61 / 13/13 | 60/61 / 13/13（持平） |
| score AUC | 0.8786 | 0.8786（持平） |
| `测试.md` | 214 行 / bare 3 / levels 80·87·34·13 | **完全一致** |
| 视觉语料 | 122 行 / bare 0 / sense 66·layout 48 | **完全一致** |
| `26年真题.md` | 409 行 / bare 6 | 410 行 / bare 6+1*，唯一差异 = 目标句 |
| 门禁 | 27 用例 / 1070 断言 | **PASS（fast + full）** |

\* 新增的“裸尾” `these animals lived in` 是 BARE_TAIL 检查器的误报 —— `in` 与 `lived`
黏合成完整谓词单位，正是用户要求的效果；同时暴露了客户端 `NO_LINE_END_WORDS`
词表法「上下文无关」的局限（S15 已分析）。

**26年真题.md 全文 410 行，逐行 diff 只有目标句一处变化**：

```
- L0 to the environment these animals lived
- L0 in and the experiences
+ L0 to the environment
+ L0 these animals lived in
+ L0 and the experiences
```

## 五、方法论沉淀（避免「改一处坏一处」循环）

1. **改候选生成处，不改选点处**：问题的根源是「无效候选被放出来」，在生成端用依存判据
   拦截，比在客户端加惩罚/词表更根本。
2. **先建对照再动手**：把改动前的服务跑在另一端口，逐行 diff 证明改动是外科手术式的
   （全文只有 1 处变化），而不是只看汇总指标。
3. **依存判据 + 表层判据双保险**：完全信任 sm 的依存会被它的挂错噪声误伤
   （`during` 案例）；完全信任表层会失去结构信息。两者取交才稳健。
4. **此前同类教训**：S16 曾试过「NP+PP 原子块」和「动宾 NP 权重」，都因伤金标回退 ——
   这次先用双端口对照确认零副作用才合入。
