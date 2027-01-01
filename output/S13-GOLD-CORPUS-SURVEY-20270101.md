# S13 金标库网络方案调研与语料采样清单建议（2027-01-01）

> 范围：只做调研与方案设计，**不改动任何源码、配置、PLAN_STATE 阶段状态**。
> 触发问题：金标库语料采样清单怎么定？网上有没有现成金标可直接用？还是必须从头建？

---

## 0. 三问直答

**① 有没有现成库可直接用？——没有可以直接搬来当"意群金标"的库。**
不存在标题为「英语意群 / sense group / 语义阶梯边界」的公开人工金标。最接近的是 **CoNLL-2001 Clause Identification**（PTB 派生的从句边界，带嵌套）与 **CoNLL-2000 Text Chunking**（扁平 IOB 短语边界），但两者都是**句法代理**，不是阅读意群标注。

**② 需要从头建吗？——人工金标要扩，但不必"从零标几百条"；也不该把网络库混进人工金标。**
推荐**三层混合**：L1 人工金标（唯一能算 AUC / 训练打分器的真标签，从 61 扩到 300–500）＋ L2 结构代理金标（UD/CoNLL 自动导出，几千条，只做回归与压力测试）＋ L3 外部效度（眼动/韵律，只做相关证据）。L1 不能由 L2 冒充 —— 这与 `f3-gold-standard.mjs` 头部「语言学标注，非实现输出回填」及 S12 报告「复核结果单独建集」的既有纪律一致。

**③ 采样清单怎么定？——按「文体 × 句长 × 结构类型 × 层级深度」四层配额抽样，见 §5。**
当前 61 条全部来自 7 个**人造语法压力块**（487 词 / 3016 字符），文体单一、无真实语料、只有 13 条标了 level（21%）。扩容量不是唯一目标，**覆盖面的结构性缺口**才是。

---

## 1. 现有金标的口径画像（本地实测）

`temp/s13-gold-profile.mjs` 对 `test/cases/f3-gold-standard.mjs` 的解析结果：

| 指标 | 值 |
|---|---|
| 边界总数 | 61 |
| 标了 `expectLevel` 的 | 13（21.3%） |
| 语料规模 | 7 块 / 487 词 / 3016 字符 |

按标注说明分类：

| 类别 | 条数 | 占比 | 对应块 |
|---|---|---|---|
| clause（各类从句引导词） | 27 | 44.3% | B1/B3/B4/B5/B7 |
| phrase（介词短语、分词/不定式、后置定语起点） | 24 | 39.3% | B2/B4/B6 |
| coord（并列/转折） | 6 | 9.8% | B5 |
| trunk（主句主干谓语，level 回落 0） | 4 | 6.6% | B1/B4 |

**关键推论**：任何"纯从句边界"数据集最多只能覆盖 **27/61 = 44%** 的现有金标；任何"纯短语 chunk"数据集最多覆盖 24/61。而且 `level` 语义（阶梯缩进、主干回落 0）在公开数据里没有对应定义。

另一个口径佐证：教学界的 **sense group / thought group**（Phrase Reading）斜线规则是「①连词前 ②长主语/宾语/补语前后 ③长介词短语前 ④to 不定式前 ⑤比较级 than 前 ⑥that 前 ⑦关系词前」——与本项目金标的三类边界几乎逐条吻合。也就是说，本项目的标注口径是**教学式阅读意群**，不是计算语言学的句法从句 / 成分树，这是不能直接复用句法树库的根因。

---

## 2. 网络候选资源逐项调查

### 2.1 优先级排序表

| 级别 | 资源 | 规模 | 许可 | 标注口径 | 与本项目契合度 |
|---|---|---|---|---|---|
| **A** | **CoNLL-2001 Clause Identification** | WSJ 15–18 训练 / 20 dev / 21 test；约 20 万词量级 | PTB/WSJ（LDC 协议） | PTB 括号树中 S/SBAR 类从句，金标分割；`(S*` / `*S)` 标记天然带**嵌套**；含 S/E/X 与 B/I/O 三套编码 | ★★★★☆ 边界+嵌套最像阶梯；但只 44% 覆盖、无 level 语义、WSJ 单一文体 |
| **A** | **UD English-EWT / GUM** | EWT 254,820 词 / 16,622 句；GUM 252,284 tokens / 14,353 句（UD 2.19） | EWT CC BY-SA 4.0；GUM CC BY-NC-SA 4.0 | UD 依存树；GUM 额外有 `const` 层（PTB 风格成分树）+ enhanced dependencies | ★★★★☆ 与 spaCy 的 UD 风格天然对齐，可导出子树 span 与深度；需自建导出规则；GUM 非商业限制 |
| **A-** | **CoNLL-2000 Text Chunking** | train 211,727 tokens（sec 15–18）/ test 47,377（sec 20） | WSJ 派生，HF 卡记「无已知许可」 | 扁平 IOB：NP/VP/PP/ADJP/ADVP/SBAR/PRT/…；由 `chunklink` 脚本从 PTB 自动导出（非人工重标） | ★★★☆☆ 唯一现成逐词边界金标、F1 协议成熟；但**无层级**，PP chunk 只有介词一词、SBAR chunk 只有 complementizer |
| **B** | **DiSCo / SitEnt clause corpus** | 训练自 SitEnt；held-out 10% = 16,515 tokens / **1,848 人工核验 clause spans** | 模型 CC BY 4.0；语料受 ISAAC Data Use Agreement 约束 | 人工核验的从句边界（B/I/E 三标签），明确「不总等于句法从句」 | ★★★☆☆ 有人工核验这一优点；但无层级、单话题（大麻合法化）、Reddit 噪声、需 DUA |
| **B** | **HCA-AMR2.0**（层级从句标注） | AMR 2.0 的 39,260 句中 19,376 句带 HCA 树 | 论文公开 | clause tree + 从句间关系，F1 98.4–100，IAA 优于 RST-DT | ★★★☆☆ 层级化最接近「阶梯」；但为语义解析设计，从句定义更受限 |
| **B** | **PTB / Treebank-3** | 100 万词 WSJ；LDC2015T13 修订版 1,203,648 词 | LDC User Agreement（付费/协议） | 完整成分括号树，每个 NP/VP/PP/S/SBAR span 可导出且**天然带嵌套深度** | ★★★★☆ 最丰富；但许可门槛 + WSJ 文体 |
| **C** | 眼动：Dundee / GECO / Provo / OneStop / Dundee Treebank | Dundee 56,212 词；GECO 54,364 词英语；Provo 2,689 词；OneStop 360 人 | 各自申请/免费/CC BY 4.0 不等 | 逐词注视时间、回视、跳读；**无逐词边界标签** | ★★☆☆☆ 只能做外部效度（wrap-up 效应），不能算 P/R |
| **C** | 韵律：BU Radio News ToBI / SEC / Aix-MARSEC | BU 7h+；SEC 子集 39,369 词 / 7,750 breaks | LDC / 各自条款 | ToBI break index 3/4、major/minor break | ★★☆☆☆ 朗读韵律边界，≠ 默读语义边界 |
| **C** | 篇章分割：WikiSection / Choi / Wiki-727K | WikiSection 38k 文档 / 1.9M 句；Choi 920 篇 | CC BY-SA 3.0 等 | 章节/主题/句子块边界 | ☆☆☆☆☆ **粒度差 1–2 个数量级**，不适用 |

### 2.2 可获取性实证（本机 2027-01-01）

| 通道 | 结果 |
|---|---|
| `raw.githubusercontent.com` UD_English-EWT `en_ewt-ud-train.conllu` | **HTTP 200，可取**；25s 内拿到 1.66MB（全文件约 15MB，需更长超时/分段） |
| 上述 1.66MB 部分解析 | **1,114 句 / 23,845 tokens / 2,334 个从句型依存 token**；分布 `conj 775`、`advcl 377`、`xcomp 316`、`ccomp 258`、`acl:relcl 230`、`acl 222`、`parataxis 94`、`csubj 43` → 全量约 **3.5 万个潜在边界**。数据量从来不是瓶颈 |
| `huggingface.co` API | HTTP 200；`eriktks/conll2000` 存在 |
| HF datasets-server `eriktks/conll2000` | **失败**：`Dataset scripts are no longer supported, but found conll2000.py`（脚本型数据集已被弃用，须走原始文件/其他加载器） |
| `clips.uantwerpen.be`（CoNLL 官网） | **连接超时**，CoNLL-2000/2001 原始 gz 未能直接下载；`/conll2001/clauses` 亦 404 |
| 论文里的旧地址 `lcg-www.uia.ac.be/conll2001/clauses/` | 已失效（2001 年域名） |

**实务含义**：UD 树库是当前唯一「许可清晰 + 通道稳定 + 与 spaCy 同口径」的大规模来源；CoNLL-2001 虽口径最接近，但官网失效且源自 LDC 协议材料，直接落地有障碍。

---

## 3. 为什么不能"直接用"——四个口径错配

1. **单位错配**：公开库标「句法从句 / 成分」，本插件标「应当成为意群起首的边界」。教学 sense group 允许在长主语后、介词短语前、`to` 不定式前断，这些在 PTB/UD 里不是 `S/SBAR` 节点。
2. **层级错配**：`level` 是**阅读阶梯缩进**（L0/L1/L2/L3，主干回落 0），不是树深度。嵌套关系从句链（B1 预期 level 3）可以用树深度近似，但「主干谓语 level 0」在树库里没有对应标签。且现有 level 标注仅 13 条，口径本身还需要更多样本固化。
3. **正负例错配**：61 条全是**正例**（应当起首），AUC 的负例来自 `/candidates` 的完整候选池。公开 chunk 库把每个词都分进某个 chunk，其「chunk 边界」与「候选池里非金标位置」不是同一分布，直接算 P/R 会虚高/虚低。
4. **文体错配**：现有语料是 7 个人造压力块；WSJ（CoNLL）、Reddit/观点文本（DiSCo）、网络评论（EWT）与插件真实阅读场景（外刊、长文、考试阅读）不同，直接迁移会把文体偏差算成算法误差。

补充：S11 曾实证 61 条 LR 交叉验证 AUC 仅 0.650，而单特征 `sub_len` 0.790、结构化先验 0.868 —— **当前瓶颈是标签数量与标签口径，不是特征或模型**，所以"换个更大的公开库"若口径不对，只会把噪声放大。

---

## 4. 推荐的三层金标体系

| 层 | 内容 | 规模目标 | 用途 | 禁止用途 |
|---|---|---|---|---|
| **L1 人工金标**（扩 `GOLD_BLOCKS`） | 教学 sense group 口径，逐句判断起首词 offset + 可选 level | 300–500 条边界、≥40 个语料块、level 标注占比 ≥50% | 召回/层级一致率、score AUC、leave-one-block-out LR、训练轻量打分器 | 不得由脚本或模型输出回填 |
| **L2 结构代理金标**（新建独立集） | 从 UD EWT/GUM（或 CoNLL-2001/2000）自动导出子树起止 + 深度 | 3,000–10,000 条 | 大规模回归、压力测试、文体鲁棒性、候选覆盖率 | 不得与 L1 混算 AUC / F1，不得写进 `f3-gold-standard.mjs` |
| **L3 外部效度** | 眼动 go-past/回视/skip、ToBI break 3/4 对齐率 | 可选 | 佐证「选出的边界确有阅读加工代价」 | 不得当训练/评测标签 |

L1 与 L2 必须**物理分文件、分评估口径**（S12 报告已定此纪律）。

---

## 5. 语料采样清单建议

### 5.1 四层配额（建议 40 块 / 约 400 条边界）

**维度 A：文体（6 类 × 6–8 块）**

| 文体 | 建议块数 | 可用来源 |
|---|---|---|
| 外刊新闻/评论 | 8 | 工作区已有 `The Economist ｜ ...html`；`测试.md` |
| 学术/说明文 | 7 | UD GUM（academic/nonfiction）、Wikipedia（CC BY-SA） |
| 文学叙事 | 6 | Project Gutenberg 公版；GECO 的 *Gulliver's Travels* 文本（仅作文本来源） |
| 考试/教学阅读 | 7 | ESL phrase-reading 教材、CET/考研长难句材料 |
| 网络/口语体 | 6 | UD EWT（blog/email/reviews/social）、GUM Reddit |
| 人造压力块（保留口径锚点） | 6 | 现有 7 块 + 按同规则新增变体 |

**维度 B：句长（每文体内均匀）**：<15 词 / 15–25 / 26–40 / >40，各约 25%。

**维度 C：结构类型（必须逐类有配额，每类 ≥25 条）**

现有 7 类（嵌套定语从句链、多重介词短语、状语从句叠加定语从句、主语/表语从句、并列混合从属、非限定动词后置定语、30 词以上真实长句）＋ **新增 6 类缺口**：
非限制性定语从句插入（逗号/破折号插入语）、比较结构（`than` / `as ... as`）、`it` 分裂句与强调结构、被动/完成体长谓语、不定式与动名词作主语/宾语、并列连词后的省略与共享成分。

**维度 D：层级深度**：level 0 / 1 / 2 / ≥3 各 ≥15%，优先把 level 标注率从 21% 提到 ≥50%；主干回落 0 的样本单列一类（现仅 4 条）。

### 5.2 每条标注的字段（向后兼容）

现有 `[offset, expectLevel|null, 说明]` 三元组保持不变，另建一份旁挂元数据（不破坏 3 个 gold/v3 用例的解析）：

```
{ blockId, source, genre, sentLen, sentIdx, offset, token, expectLevel|null,
  kind: clause|phrase|coord|trunk|insert|comparison|..., note,
  annotator, adjudicated, configStamp, split: dev|test|holdout }
```

`configStamp` 记 `/config` 版本或 `score` 权重指纹（S12 已接通运行态参数，避免不同配置下混算）。

### 5.3 复核流程

1. **候选清单先行**：对每块调用真实 `/candidates`，导出 `offset + 词 + score + kind + levelRole + 前后 20 词`，人工只做「是/否 + level + 类型」判断（这就是 S12 报告 §四 第 1 步的产出）。
2. **每批 50 条**，双标独立复核，报 Cohen's κ；κ < 0.8 先修订标注指南再继续。
3. **不用负例标注**：负例 = 候选池中未被判为正例的位置；只需保证 `/candidates` 候选池完整（v3 契约已覆盖 61/61 金标边界）。
4. 争议条目由第三人裁决，并记录 `adjudicated=true`。
5. **三集划分**：dev（调 `/config` 参数与打分器）/ test（锁定、不回看）/ holdout（最终验收）。禁止用 test 调阈值。

### 5.4 达标判据（沿用 S11/S12 红线）

扩完后重跑 leave-one-block-out LR；只有当 **AUC > 0.868**（当前结构化先验）且守住金标召回 60/61、层级 13/13、阶梯污染 0、行长/碎片/裸尾红线，才考虑用训练式打分器替换先验。否则继续把 `score` 当结构化先验、只做参数微调。

---

## 6. 可执行落地步骤（不涉及源码改动）

```bash
# 1) 取 UD 树库（通道已验证，需放长超时）
curl -L --max-time 180 -o temp/s13-ewt-train.conllu \
  https://raw.githubusercontent.com/UniversalDependencies/UD_English-EWT/master/en_ewt-ud-train.conllu
curl -L --max-time 180 -o temp/s13-gum-train.conllu \
  https://raw.githubusercontent.com/UniversalDependencies/UD_English-GUM/master/en_gum-ud-train.conllu

# 2) 从 CoNLL-U 导出 L2 结构代理边界（子树 span 起点 + 深度），单独建集
#    关系优先级：acl:relcl / advcl / ccomp / xcomp / csubj / conj / parataxis / case+nmod

# 3) 对每块语料生成 L1 人工复核清单
#    POST http://127.0.0.1:8765/candidates {text} → 导出 offset/score/kind/levelRole/上下文

# 4) 每批 50 条复核 → 单独建集 → 累计几百条后重跑 LR / AUC
```

CoNLL-2001 若确需使用，建议走 **UD/GUM `const` 层或 PTB 派生规则自行导出**，而非追寻已失效的 2001 官网；且须在报告中声明 LDC/PTB 许可来源，不要提交原始 WSJ 文本进仓库。

---

## 7. 风险与许可要点

- **许可**：UD EWT CC BY-SA 4.0（宽松，需署名+相同方式共享）；GUM CC BY-NC-SA 4.0（**非商业**）；PTB/WSJ/CoNLL 系列受 LDC 协议约束；DiSCo/ISAAC 语料另有 DUA；GECO 免费但非 CC、不可再分发。若插件商用，优先 EWT + 公版文本 + 自标。
- **不要提交原始语料**：`temp/` 已被 `.gitignore` 覆盖；L2 导出结果建议只存边界 offset/标签，不存全文。
- **口径漂移**：新增语料若来自真实外刊，标点/插入语密度远高于人造压力块，可能暴露现有 `NO_LINE_END_WORDS` / 版式补断的新问题 —— 这是**有价值的发现**，应记为下一轮打磨输入，而不是把金标改成迁就算法。

---

## 8. 参考链接

- CoNLL-2001 Clause Identification：https://aclanthology.org/W01-0708/ ｜ https://arxiv.org/pdf/cs/0107016.pdf
- CoNLL-2000 Chunking：https://www.clips.uantwerpen.be/conll2000/chunking/ ｜ HF `eriktks/conll2000`
- UD English EWT / GUM：https://universaldependencies.org/treebanks/en_ewt/ ｜ https://universaldependencies.org/treebanks/en_gum/
- GUM 多层标注（含 const）：https://gucorpling.org/gum/annotations.html
- DiSCo / SitEnt / ISAAC：https://huggingface.co/BabakScrapes/disco-clause-segmenter ｜ https://github.com/BabakHemmatian/Illinois_Social_Attitudes
- HCA-AMR2.0：https://doi.org/10.3390/app13169412
- 眼动语料综述表：https://pmc.ncbi.nlm.nih.gov/articles/PMC9383681/table/Tab1/ ｜ Provo https://osf.io/sjefs
- Penn Treebank：https://catalog.ldc.upenn.edu/LDC99T42
- WikiSection（不适用，仅备查）：https://github.com/sebastianarnold/WikiSection
- Phrase Reading / Sense Group 教学规则：https://www.chart.co.jp/goods/item/eigo/mokuji_naiyou/37873/37873_naiyou.pdf

---

## 9. 对「8 大语法盲区 + 4 类文体均衡」外部建议的核对与融合（补充）

### 9.1 先纠一个口径错误：AUC 目标

外部建议称「扩到 250–300 条把 LR 模型 AUC 拉升到 0.85+」。核查 S11 报告原文：

> 判别力分析（**170 候选 / 61 正例**）…… 另用 **170 样本** leave-one-block-out 逻辑回归试过训练打分器，AUC 仅 0.650，**低于单个 `sub_len`**。

即：61 是**正例边界数**，170 才是 LR 的训练样本数（候选池）。把"金标条数"当成"训练样本数"是混淆；且样本量增加不保证 AUC 上升，上限由特征与标签口径决定。更关键的是 **0.85 < 当前结构化先验 0.868** —— 即便达到也没有替换价值。达标线应为 **AUC > 0.868**，且在新集与 legacy 双基准上都不回退（S12 报告 §四 已定）。

### 9.2「黄金三原则」与现有实现对照

| 原则 | 现有实现 | 判定 |
|---|---|---|
| 行尾禁虚词 | `NO_LINE_END_WORDS`（S12 已并入 `RELATIVES` 与核心介词）、`HARD_GAP_RE` | **已实现为选点偏好**，非绝对硬约束；S12 真机仍有 2 条裸尾。作为**标注口径/验收判据**正确，若改写成算法硬规则会重演 S11 已否掉的回归 |
| 主干必顶格 | `DEP_TRUNK=root` → `deriveServiceLevels` 中 `level=0`；`levelRole='trunk'` | 已实现，但依赖服务端**是否给出 trunk 候选**（见 9.3） |
| 标点必换气 | `HARD_GAP_RE = /[;:—–,]/` + `isHardBoundary` | 已覆盖分号/冒号/破折号/逗号；实测 G8 达标 |

结论：三原则不必再实现一遍，最有价值的用法是把它变成**每条金标的验收判据**（记录算法是否违反），而不只是标注指南。

### 9.3 8 类例句的真实链路实测（`temp/s13-eight-probe.mjs`，真实 `/candidates` + `planVstfLines`）

| 类 | cands | trunk 候选 | 实测表现 | 盲区判定 |
|---|---|---|---|---|
| G1 多重定语从句链 | 6 | [58] | L0/L1/L2/L0 完美，主干顶格 | **已修好**（S10/S11 成果），配额可降 |
| G2 插入语/同位语 | 5 | [75] | `submitted by the auditors,` 与 `decided to postpone the vote.` 均为 **L2**，主干未回落 0 | **真盲区，最高优先级** |
| G3 分词作状语 | 4 | **[]** | 3 行全 L0，断点全是 layout | 版式补断，非语义盲区 |
| G4 主干长并列 | 5 | **[]** | `yet` 领起新行但全 L0，第二主干未被识别为 trunk | **真盲区（主干丢失）** |
| G5 倒装 | 4 | [40] | 4 行全 L0，三个断点全 layout | 层级未错乱，但候选稀薄、主干可疑 |
| G6 名词性从句 | 4 | **[]** | `within a single generation remains one` 把主句谓语 `remains` 夹在行中 | **真盲区** |
| G7 介词/属格嵌套 | 3 | **[]** | 介词链未切碎，首行 7 词（成分完整性覆盖节奏） | 基本达标，配额可降 |
| G8 标点与引语 | 7 | **[]** | 冒号、分号右侧均断行 | **已达标**，配额可降 |

**比外部建议更深一层的发现**：8 类中有 5 类 `trunkCands=[]`。即「主干丢失/层级错乱」的根因主要在**解析层**——服务端 `_spine_verbs` / root 主干识别没有覆盖这些句式，而不是选点或版式节奏。扩金标能**度量**这个缺陷，但**不能修复**它；真正对应的是 S12 报告剩余事项 ②（`en_core_web_md/trf` 或自定义从句组件替代 `_spine_verbs`）。因此这 240 条金标同时也是模型 A/B 的最佳试金石：同一批句子，换模型前后的 trunk 覆盖率可直接对比。

### 9.4 融合后的配额（总 240，按实测重新分配）

| 类 | 外部配额 | 建议配额 | 理由 |
|---|---|---|---|
| G1 | 40 | **20** | 已修好，保留作回归锚点即可 |
| G2 | 35 | **40** | 主干未回落，实测最严重 |
| G3 | 35 | **30** | 版式补断，需标清"非语义边界" |
| G4 | 30 | **35** | 主干丢失 |
| G5 | 25 | **30** | 候选稀薄、倒装主干可疑 |
| G6 | 25 | **35** | 主句谓语未领起新行 |
| G7 | 25 | **25** | 维持 |
| G8 | 25 | **25** | 已达标，主要测硬边界不被污染 |
| 合计 | 240 | **240** | |

**外部建议里缺、须补上的**：句长 4 档配额、层级深度 0/1/2/≥3 配额、level 标注率 ≥50%、每批 50 条双标复核（κ≥0.8）、dev/test/holdout 三集、`configStamp`、负例取 `/candidates` 候选池不标注。另外「技术文档类专攻 If/Unless/Provided that 条件状语嵌套」在 8 类中无对应类（G3 是分词状语、G8 是标点），建议并入 G4 或新增 G9，否则 60 条技术文档无配额可填。

### 9.5 工具链与版权风险

- **Google 表格**：与现有 `temp/` + JSON + 门禁/CDP 本地证据链不一致，且引入外部服务与账号依赖。改用本地 CSV/JSON（仍可用表格软件打开），保留 git 可 diff 的文本格式。
- **版权**：Samuel Johnson / Jane Austen / Henry James 属公版可用；**The Economist、NYT、Nature/Science、arXiv 受版权**（本地那份 Economist HTML 也只是本地阅读用）。入库只存 `出处元数据 + offset + 标签`，不存全文，更不要外发到第三方表格。
- **「生成 50 条精选英文长难句」**：若由模型生成，会重演现有 61 条「7 个人造压力块 / 487 词」的文体单一问题，恰与建议自己的"防过拟合"目标矛盾。应从**真实语料抽句并保留出处**。
- **「y 通过 / e 改断点序号」审核脚本**：方向对，但应审核 `/candidates` 的**候选边界**（判「是否意群起首 + level + kind」），而不是修改算法输出的断点序号——后者等于把算法输出回填成金标，违反 `f3-gold-standard.mjs` 头部纪律。可展示服务端切分作参考，但人工判断须独立记录，并保存「人-算法差异」用于诊断解析层缺陷。
- **独立建集**：`gold-v2-240.json` + `gold-v1-legacy.json` 与 S12「单独建集、不混算 AUC」一致，采纳；但需兼容现有 `[offset, expectLevel|null, 说明]` 三元组解析与 `test/manifest.json` 用例登记。
