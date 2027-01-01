---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_a78abbae01a911f2b7a2525400f8a581
    ReservedCode1: 0B2oyf7VFK7CR6ia6VrsmKHdI95dC/EIH9oqGkUDun05v+lOF3/4W0i6hoM1lFygBckE3w4Bu3eJQMaFsotNuBOPeHPuDYmoauuHt7wQhDNoSzuD0OXEdmq9507hT7dvt7F1RdElqbAk/l/EBxWPLier0ZKKsQ3voyk35EpUfs3KRNi0x763JQVjuTE=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_a78abbae01a911f2b7a2525400f8a581
    ReservedCode2: 0B2oyf7VFK7CR6ia6VrsmKHdI95dC/EIH9oqGkUDun05v+lOF3/4W0i6hoM1lFygBckE3w4Bu3eJQMaFsotNuBOPeHPuDYmoauuHt7wQhDNoSzuD0OXEdmq9507hT7dvt7F1RdElqbAk/l/EBxWPLier0ZKKsQ3voyk35EpUfs3KRNi0x763JQVjuTE=
---

# VSTF 句法服务

给 `english_reading` 插件的 F3（意群视觉阶梯）提供基于 spaCy 依存分析的**语法边界候选点**。

## 职责边界（v3，2026-12-31 完整改进）

| 归服务端 | 归插件侧 `src/lib/vstf.ts` |
|---|---|
| 完整依存树、真 `constituent` 成分区间、连续 `score` 判别分、`levelRole`、权威 `level`、`doc.sents` 句界、`/config` 配置与 `/health` 状态 | 版式节奏（每行目标词数）、语义锚点分段与窗口补断、DOM 渲染、缓存与降级 |

服务端掌握完整依存树并负责**结构信息 + 判别式打分**；插件侧只负责**呈现节奏与落地**。
词数节奏不是非语言学约束，而是意群阅读的版式目标（每行 3–6 词）；
窗口内「断在哪个候选」完全由 `score` 决定，且语义锚点先硬保底占位。

> **v1 的架构问题**：`level` 仅作诊断、插件侧与规则引擎共用「6 词窗口吸附」
> （`score = |idx-target|*2 + penalty`），语法分档最多抵消 2 词距离差，
> 于是 spaCy 已正确识别的 `who/that/which` 三层嵌套定语从句被窗口吞掉；
> 层级再由「单调栈深」重算，只增不减。实测强语法候选召回仅 64.1%、
> 断点层级与服务端一致率 34.9%。结论：信息在 API 边界被主动丢弃。
>
> **v2 的修复**：服务端输出成分结构，插件侧走服务专属规划器
> （`planStructuredBreaks`：强度降序 → 同强度最靠左；`deriveServiceLevels`：
> 直接采信可升可降的 `level`）。规则引擎保留原窗口吸附，两者不再强制同口径。
>
> **v3 的改进**：61 项人工金标反推显示解析能力已足够（61/61 金标边界都在候选里、
> 层级 13/13），瓶颈是**选点判别力与阶梯污染**。因此服务端改为输出连续 `score`
> （金标校准 AUC 0.868，5 档 `strength` 只有 0.770）、真 `constituent` 区间、
> `levelRole` 与 `doc.sents` 句界；插件侧把断点分 `sense` / `layout` 两级，
> `layout` 继承上一行层级（阶梯污染 21/49 → 0），并用语义锚点保证高分从句
> 不被词数节奏吞掉（`who stayed behind`，score 0.80）。

兼容性：候选**不带** `strength` 时（旧服务、T1 测试桩）插件侧自动回退到 v1 链路；
带 `strength` 但**不带** `score` 时走 v2 链路，行为不变。

## 环境

已创建 conda 环境 `vstf-service`（Python 3.12），装好 `spacy==3.8.21` + `en_core_web_sm` + `fastapi` + `uvicorn`。

重建方式：

```bash
$HOME/miniconda3/bin/conda create -n vstf-service python=3.12 -y
$HOME/miniconda3/envs/vstf-service/bin/pip install -r requirements.txt
$HOME/miniconda3/envs/vstf-service/bin/python -m spacy download en_core_web_sm
```

## 启动 / 停止

```bash
./start.sh                    # 前台运行，Ctrl-C 停止
nohup ./start.sh > svc.log 2>&1 &   # 后台运行

# 停止（按端口找进程）
lsof -nP -iTCP:8765 -sTCP:LISTEN | awk 'NR>1{print $2}' | xargs -r kill
```

可用环境变量覆盖：`VSTF_PYTHON`、`VSTF_PORT`（默认 8765）、`VSTF_SPACY_MODEL`。

## API

### `GET /health`

```json
{"status":"ok","service":"vstf-syntax","model":"en_core_web_sm","spacy_version":"3.8.21","maxLevel":3,"contract":"v3","configVersion":"v3.0"}
```

插件每 30s（TTL）探活一次；探活失败则降级到规则引擎，状态栏显示「引擎：规则」。
v3 起 `contract` / `configVersion` / `model` 等状态会被客户端 `getVstfServiceInfo()` 消费，供诊断与断言。

### `GET /config` 与 `PUT /config`

返回/合并版本化配置（打分权重 `score`、`senseThreshold`、`layoutTargetWords`）；
PUT 补丁后 `version` 自动递增。PUT 请求体必须带 `patch` 包装：

```json
{"patch": {"senseThreshold": 0.9, "layoutTargetWords": 4}}
```

`senseThreshold` 决定哪些高分候选成为语义锚点（sense），`layoutTargetWords` 是版式节奏上界
（客户端滑块的 `maxWordsPerChunk` 可更紧，服务配置只收紧不放宽）。两者此前只是纸面配置，
S12 起由 `/candidates` 的 `meta` 下达到客户端规划器，`/health` 同样暴露；客户端缓存键含参数指纹，
配置热更新后旧规划结果自动失效。`POST /candidates` 也可带 `overrides` 做请求级覆盖，
评估脚本可据此扫参数出对照表，无需重启服务。

实测 A/B/C（同一段落，`HttpBreakProvider.sync` 生产链路）：默认 `0.45/6` → 17 断点；
`senseThreshold=0.9` → 16 断点；再 `layoutTargetWords=4` → 20 断点，参数确实驱动选点。

### `POST /candidates`

请求：

```json
{"text": "He left the company after the audit that the regulator had ordered in March exposed serious gaps in the reporting of losses."}
```

响应：

```json
{
  "candidates": [
    {"offset": 20, "level": 1, "dep": "mark",  "token": "after", "hard": false, "root": false, "span": [20, 36], "kind": "clause", "strength": 3},
    {"offset": 36, "level": 2, "dep": "relcl", "token": "that",  "hard": false, "root": false, "span": [36, 67], "kind": "clause", "strength": 3},
    {"offset": 67, "level": 3, "dep": "prep",  "token": "in",    "hard": false, "root": false, "span": [67, 97], "kind": "pp",     "strength": 2}
  ],
  "sentenceCount": 1,
  "atoms": []
}
```

- `offset`：相对 `text` 的**字符偏移**，指向块起首位置（通常是 that/which/after/in 等引导词）
- `level`：该块的**权威**嵌套深度，0–3，封顶 3；v2 起插件直接采信，可升可降
- `dep`：spaCy 依存关系名，用于调试与断言
- `span`：v2 近似成分区间 `[start, end)`（到下一个强候选为止），**保留兼容但不参与 v3 决策**
- `kind`：`trunk` / `clause` / `coord` / `pp` / `punct` / `chunk` / `plain`
- `strength`：v2 断点强度 0–4；v3 由连续 `score` 取代，仅作兼容保留
- `hard` / `root`：硬断点与主句主干锚点（`root` 由按句计算的 `_spine_verbs` 补齐小模型漏判的 ROOT）

v3 新增字段（响应还带 `sentences:[[start,end]]` 与 `meta`）：

- `score`：连续判别分 0–1，由成分类型、真成分词数、依存距离、标点、词形态等结构特征合成；
  离线金标校准 AUC 0.88（S14；S16 为 0.879）。**窗口内选点唯一依据**，不含任何词数窗口项
- `constituent`：真实 `token.subtree` 成分区间 `[start, end)`；替代近似 `span` 做成分完整优先判定
- `spanWords`：真成分词数
- `levelRole`：`clause` / `trunk` 可改变缩进层级；`inherit` 必须继承上一行层级。
  逗号后关系代词领起的真实从句即使被句读分支记成 `kind=punct`，也会被升级为 `clause`
- `meta`：`contract` / `configVersion` / `model` / `candidateCount` / `sentenceCount` / `scoreBaselineAuc`
  / `senseThreshold` / `layoutTargetWords`（后两项由客户端消费，用于 `/config` 热更新）

## S14：spaCy 既有信号清单（零成本，全部来自 `en_core_web_sm` 单次解析）

| 信号 | 用途 | 落点 |
| --- | --- | --- |
| `token.morph` `VerbForm=Fin/Inf/Part` | 限定谓语判定：排除 `to` 不定式 / 助动词后原形 / 分词 | `_morph_fin` / `_is_finite` / `_is_clause_verb` |
| `token.dep_ ∈ {aux, auxpass}` | 「限定助动词 + 非限定实义动词」复合谓语：`did realize` / `has reshaped` / `was released` | `FINITE_AUX_DEPS`、`_clause_head` |
| 助动词后接从句（`advcl/acl/relcl/ccomp/xcomp/csubj`） | 助动词起首的从句锚点（G5 `was released`） | `_clause_anchor_info` |
| `sent.root` | 主句主干锚点（G4/G6），起点取主句最左成分而非谓语本身 | `_spine_verbs` |
| 主语子树 + `doc.noun_chunks` 词数 | 长主语（≥4 词）时在谓语起点补主干锚点（G7） | `_spine_verbs` / `nc_len` |
| 倒装（`aux < nsubj < root`） | 实义谓语另立锚点，避免 `Seldom` 被切成 1 词行 | `_spine_verbs` |
| `CCONJ` + `conj` 且带自己主语 | 并列分句升级为 `clause` 语义锚点（`He arrived and she left` / `, yet it imposes`） | `_coord_clause_target`、`_assign_v3` 强制 `forced_role=clause` |
| `than` 比较从句（sm 常判 `than=prep → pobj → acl`） | `than` 处立 `advcl` 锚点，从句内部 `acl` 不再单独成候选 | `_comparative_clauses` |
| `doc.ents` | 命名实体并入 `atoms`（`New York Times` / `the European Commission`） | `_noun_atoms` |
| `doc.noun_chunks` | 2–5 词名词块并入 `atoms`，保护限定词+形容词+中心名词 | `_noun_atoms` |
| 固定多词功能短语表 | `because of` / `according to` / `such as` / `in order to` 内部不可断（刻意不含 `more than` / `rather than`） | `FIXED_PHRASES` |

设计约束：以上信号只增加「锚点候选与原子块」，不改动 v3 契约字段与客户端选点算法；
所有候选仍受 `score` 连续判别与窗口约束，无新增语料库、无硬编码句库。

## S16：把「主句骨架 + 从句嵌套」摆正（2027-01-01 晚）

触发：`测试.md` 首句（`Ye who listen with credulity ... attend to the history of Rasselas`）
的缩进把两个定语从句混进了主句层，读者看不出 `Ye`（主语）— `attend to`（谓语）骨架。

| 改动 | 依据（全部来自 spaCy 输出） | 效果 |
| --- | --- | --- |
| `_find_main_predicate` + `_main_pred_map` | ROOT 不是谓词（`ROOT=Ye`）时，在限定动词里取「自身不在从句类 dep、且没有自己主语」的谓语（唯一候选 = `attend`） | `attend` 稳定为 trunk/L0（不再靠「谓语恰好紧跟逗号」的偶然条件） |
| `_indent_level` 重写 | 从句边逐层计数；`mark` 不单独计层（它与中心谓词同层）；路径在修复后的主句谓语处截断 | relcl 之内的 ccomp 回到 L2（`that age ...` / `and that ...`）；主句谓语及其子树回 L0；`in whose dominions ... begins` 类从句归位 |
| `_spine_verbs` 兜底加守卫 | ROOT 已是限定谓语时，不再启用「最后一个限定动词」兜底 | 句尾的 relcl 谓语（`of which the summits overhang`）不再被误升为 L0；`测试.md` 裸尾 5 → 3 |
| `_prep_rel_clause` | 介词 + 关系代词（`in whose` / `of which`）由从句谓语领起时，按从句锚点（dep = relcl/advcl）立项 | `in whose dominions` / `of which the summits` 成 L1 语义锚点，从句内部恢复缩进 |
| 客户端 `allowsShortLeft` | 仅 relcl / acl 锚点允许左侧只 1 词（先行词单列），并进入 `finalizeBreaks` 的 tight 集合 | `Ye / who listen ...`、`Students / who wish ...` 可成行；门禁 `0 碎片行` 判定把「名词/代词 + 紧随关系词」排除在碎片之外 |

未采纳的试验（已回退，留档避免重复踩）：① 名词 + 后置介词短语并入 `atoms`
（`the second floor of the building`）—— 与金标「长 NP 在 of 处断」冲突，召回 60→54；
② 动宾 NP 起点给 `np` 权重 —— 抢掉金标不定式边界（`to analyse ...`）。两者都说明：
**金标认可的意群边界优先于「整块保护」的直觉**。

## 层级算法

沿 token 到主句谓语（修复后的主句谓语，否则 ROOT）的依存路径累计「从句层」边：

- **计入**：`advcl`、`acl`/`relcl`、`xcomp`、`ccomp`、`csubj`/`csubjpass`（`CLAUSE_LEVEL_DEPS`）
- **`mark`（引导词 that/if/after）不单独计层**：它与被引导的谓词同属一个从句；
  旧规则靠「相邻从句边合并」间接抵消，会把 relcl 内嵌的 ccomp 也压成同层（S16 修正）
- **`prep` 不计层**（介词短语不构成缩进层；`in the reporting of losses` 仍是同一层）
- **并列（`cc`/`conj`）不增层**
- **ROOT 非谓词时以 `_find_main_predicate` 找回的主句谓语为第 0 层，路径到它即停**：
  `attend` 及其子树 L0，修饰主语的 relcl L1（S16）
- 封顶 `MAX_LEVEL=3`，与插件侧 `VSTF_MAX_LEVEL` 一致
- **v2 起 `level` 是权威层级**：插件侧 `deriveServiceLevels` 直接采信，可随成分结束回落；
  不再由 `deriveLevels` 的单调栈深重算（后者降级为规则引擎 / v1 契约专用兜底）
- **v3 起 `levelRole` 决定 `level` 是否生效**：只有 `clause` / `trunk` 的语义断点采信权威层级；
  `inherit`（pp / coord / punct / plain / chunk）的版式断点一律继承上一行层级。
  这修正了「`_indent_level` 是路径深度而非行缩进层级」导致的阶梯污染：
  介词 `of` 在 `relcl` 路径下会被算成 L1，但作为版式补断不该抬升缩进

`MAX_LEVEL=3` 有实证依据：依存树库统计显示真实语言的中心递归不超过 3 层；三层及以上结构 MDD（平均依存距离）已超过 4，接近人类句法复杂度上限。

## S17：悬空附着词与谓词黏合（2027-01-01 深夜）

**原则：断点候选必须是成分起首。** 依存语法上，一个 token 能领起新成分，当且仅当它开启一个
有自己的子树的短语；只「补完」前面成分的 token 不行。落到介词上：

- **带补语的介词**（`pobj`/`agent`/`pcomp` 子节点，或表层紧跟 NP/带补语介词组）→ PP 起首，正常立 `pp` 候选；
- **悬空介词**（无任何补语：省略引导词的关系从句尾巴 `the environment these animals lived in`、
  简化定语从句 `the data compiled from ...`）→ 是前面谓词的收尾成分，**不立候选**，
  且 `动词+悬空介词` 并入 atoms（客户端版式兜底只从授权候选里选，双保险）；
- **动词小品词 `prt`**（`went up / put down / go on`）→ 与动词构成一个词汇单位，同样并入 atoms。

表层判据 `_prep_has_complement` 是必须的：sm 偶尔把 NP 挂错位置（金标 B2 的 `during`：
pobj 被挂到后面的 before 上，during 反而看起来无补语）——只有后面跟着连词/标点/从句引导词的
介词才是真正的悬空介词。**验证**：26年真题.md 410 行中只有目标句一处变化
（`...lived` / `in and...` → `...lived in` 单行黏合），金标 60/61、AUC、测试.md、视觉语料逐项与 S16 完全一致。

## S18：行尾合法性 leftBad（2027-01-01 深夜）

原则贯彻：客户端不再用 `NO_LINE_END_WORDS` 词表（约 60 词，按词形上下文无关判断）猜
「这个词能不能收尾」——v3 候选新增 `leftBad` 字段，由服务端依存判断：

- `_LINE_LEAD_DEPS = {det, poss, mark, aux, auxpass, cc, preconj, case, expl}`：只出现在
  成分**起首**的功能角色，留在行尾即成分被劈开；
- **带补语的 prep** 行尾非法（prep 与宾语被拆）；**悬空 prep 可以收尾**（`lived in`，
  S17 黏合）；**prt 不含**（`went down` / `going up` 收尾正是短语动词黏合）；
- 关系代词（限代词性主语/宾语）领起 relcl，不可与从句谓语分行；
- ROOT 位系动词（`... is / happy`）。

客户端 v3 读该字段；字段缺失 / 非 v3 回落词表（规则引擎语义保留）。
同时删除了客户端对服务端候选的两处词面否决（`OF_MIN_LEFT`、客户端 FIXED_PHRASES）——
双 bundle 逐行对照证明它们在真实文本上零作用（服务端 atoms 已覆盖）。
实证收益：dep=expl 让 `A woman says there / have been...` 的悬挂行尾被发现（词表没有
there）；词表里的 `those` 曾误伤 relcl 锚点，已解除。
遗留：服务端 `of`-only 原子块、`CLAUSE_VERB_TAGS`、`_RELATIVE_WORDS` 仍待依存化
（需逐一双端口验证）；客户端 `spanWords > max` 抑制与 max 软成本改造应一并做。

## S19：残留信号依存化 + 里程碑记录（2027-01-02）

S18 遗留三项逐一验证的结果：

- **`CLAUSE_VERB_TAGS` 移除**：限定谓语判定全部走 morph（`VerbForm=Fin`，见 `_is_finite`
  / `_morph_fin`）。tag 白名单区分不了 `VB` 的祈使（Fin）与 to 不定式 / 助动词后原形
  （Inf）——VB=Inf 不再立候选。金标不回退，AUC 0.8786→0.8876（非限定动词候选曾是
  判别力噪声），xcomp 边界归位（`was required / to propose whatever / might contribute / to make...`）。
- **`_RELATIVE_WORDS` / `_SUBORDINATING_WORDS` 移除**：关系词/从属连词判定改走 spaCy
  信号——`dep=mark` 覆盖全部从属连词（because/although/if/as…），tag WDT/WP/WP$/WRB
  覆盖全部关系代词与 wh- 副词。探针实证 sm 的 PronType=Rel 形态不可靠（who/which 都
  不带 Rel），tag+dep 信号完全覆盖词表在语料上的作用：三份语料零行为变化。
- **`of`-only 原子块保留（泛化被实证否决）**：曾把 `_noun_atoms` 泛化到任意 prep+pobj，
  双端口对照显示 with/from 类 PP 与 of 短语不同——`shook spices / from the rocks`、
  `a communication / with the rest` 的边界本身是合法意群交界，泛化后全被原子块吞掉
  （测试.md over6 4→5、26年真题 over6 12→15、AUC −0.0007，且被迫主谓分家）。
  of 短语是名词性所属/部分结构（整体不可拆），其他介词引入可独立成行的修饰语。
  依据写入 `_noun_atoms` docstring——这条界线是验证过的取舍，不是隐藏硬编码。

## 已知限制

1. 无缓存：同一文本重复请求会重复分析（插件侧有 512 条规划缓存兜底）
2. 首屏延迟 = 一次批量候选请求；服务停止时约等于一次探活超时（1200ms）
3. 无 /break 端点（切块规划仍在插件侧，服务提供 /health、/config 与 /candidates；
   v3 的 `score` / `constituent` / `levelRole` 已是决策就绪结构信息，词数节奏仅作版式呈现）
4. 句子边界用 spaCy `doc.sents`，缩写、引文可能在边界处误判
5. 引擎恢复由插件的渲染事件驱动（规则分支 60s 重探一次、失败态探活 5s 限频），**不加定时器自恢复**：用户长时间静止、不触发任何渲染时，服务恢复后引擎要到下一次渲染才会切回服务模式
*（内容由AI生成，仅供参考）*
