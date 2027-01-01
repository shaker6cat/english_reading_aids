# S14 把 spaCy 既有信号吃干吃净：morph / noun_chunks / ents / cc-conj / than（2027-01-01）

## 阶段汇报

用户命题：不新增语料库、不引入新依赖，把 `en_core_web_sm` 单次解析已经给出的信号全部用起来。
本轮**只改服务端** `tools/vstf-service/server.py`（客户端 `src/` 零改动、v3 契约字段零改动、金标 61 条零改动），
接入 6 类此前被浪费的信号，并用统一评估脚本（`temp/s14-eval.mjs`）逐轮回归收敛。

结果：金标召回 **60/61**、层级 **13/13** 持平；`score` 判别 AUC **0.8626 → 0.8758**；
金标语义断点 sense 57 → **66**、版式补断 layout 53 → **46**（更多边界由结构分直接选中，而非版式兜底）；
金标与真机语料阶梯污染均为 **0**、裸尾 **0**、最长行 7/10 不变；真机 123 行且 DOM 与离线复算 **123/123** 一致。
门禁 27 用例 / 1070 断言全绿。

## 一、接入的信号清单（全部来自同一次 `nlp(text)`）

| 信号 | spaCy 现实（实测） | 用法 | 落点 |
|---|---|---|---|
| `token.morph` `VerbForm=Fin/Inf/Part` | `tag=VB` 混杂 `to` 不定式（G2 `postpone` Inf）与助动词后原形（G4 `reduces` 被标 ccomp，`must defend` Inf） | 限定谓语判定：只有 `Fin` 才算限定；`_is_finite` 再认「限定助动词 + 非限定实义动词」 | `_morph_fin` / `_is_finite` / `_is_clause_verb` |
| `dep=aux / auxpass` | `did realize`（realize Inf）、`has reshaped`、`was released`、`had used` 的限定信息全在助动词上 | 从句起首是助动词时，把它认成该从句的起点，打分/层级/角色改用真正谓语（`_clause_head`） | `FINITE_AUX_DEPS`、`_clause_head`、`_clause_anchor_info` |
| 从句标记 `advcl/acl/relcl/ccomp/xcomp/csubj` | G2 `, having reviewed ...` 的 `reviewed` 是 advcl，但前一词 `having` 无依存标签可判 | 句读后起首的分 token 不再一律记 `punct/inherit`，按真实从句 dep + 层级立项 | `_clause_anchor_info` + `extract_candidates` 句读分支 |
| `sent.root` | G4 `imposes`、G6 `remains`、B4 `announced` 都已是 ROOT，但旧逻辑要求「前面有句读」才采信 | 主句起点取「最左成分」当 trunk 硬锚点；跳过前置从句与并列项 | `_spine_verbs` (1) |
| `doc.noun_chunks` | 长主语（≥4 词）时主语/谓语必须能分开（G7 `The rapid adoption ... / has reshaped ...`）；基础 NP 不应被拆（`the repair`） | ① 名词块词数参与「长主语 → 谓语起点锚点」判定；② 2–5 词名词块并入 `atoms` | `_spine_verbs` (`nc_len`) / `_noun_atoms` |
| `CCONJ` + `conj`（带自己主语） | `He arrived and she left` 的 `left` 是 conj 且有 nsubj；`, and they must defend` 的 `and` 甚至被记成 punct | 识别并列分句起点，在 `_assign_v3` 强制 `kind=clause / role=clause`，不再当 1 词 coord 低估成分 | `_coord_clause_target`、`_assign_v3` (`forced_role`) |
| `than` 比较从句 | sm 常判 `than=prep → specification(pobj) → required(acl)`，比较从句谓语藏在 pobj 子树里 | 在 `than` 处立 `advcl` 锚点（层级取从句谓语），从句内部 `acl` 不再单独成候选 | `_comparative_clauses`、`comp_inner` |
| `doc.ents` | `New York Times` / `the European Commission` / `April 1990` | ≥2 token、≤60 字符、无硬标点 → 并入 `atoms`，实体内不可断 | `_noun_atoms` |
| 固定多词功能短语（词序列匹配） | `because of` / `according to` / `such as` 会被拆成 `of`/`to` 行首 | 38 个短语并入 `atoms`（**刻意不含** `more than` / `rather than`：than 从句本身是语义断点） | `FIXED_PHRASES` |

设计约束（写进 README）：这些信号**只增加「锚点候选与原子块」**，不改 v3 契约字段与客户端选点算法；
所有候选仍受连续 `score` 与词数窗口约束，没有句库、没有硬编码句子。

## 二、改动（2 个文件，+370/−26）

1. `tools/vstf-service/server.py`
   - 新增 S14 区块（约 145 行）：`FINITE_AUX_DEPS`、`_morph_fin`、`_is_finite`、`_is_clause_verb`、`_clause_head`、
     `_clause_anchor_info`、`_has_own_subject`、`_coord_clause_target`、`FIXED_PHRASES`、`_comparative_clauses`。
   - `_spine_verbs`：`verbs` 改由 `VerbForm=Fin` 界定（排除 AUX/情态，修 `and they / must defend` 与 `because ... / had used` 的层级）；
     ROOT 长主语补谓语起点锚点（含主语后 advmod/neg 副词，修 `since then still / carries`）；倒装另锚实义谓语。
     **本轮新修一处潜伏 bug**：`clause_start == 0` 是文档偏移，同一段落第二句起「主语在句首」判断失效
     （实测出现 DET `The` 被当成 trunk 锚点、`were left` 掉到 L1）；改为与 `sent_start` 比较后行为不再随句位置漂移。
   - 新规则 `close_comp`：主句谓语后 1 词内紧跟 `ccomp/xcomp/advcl/csubj`（`concluded that` / `announced that` / `decided to`）时，
     不在谓语处立硬锚点——否则硬锚点与紧邻的 `that` 从句语义锚点相距不足 min 词互相吞并，会把金标 `concluded || that ...` 挤掉（实测 60→58）。
   - `_assign_v3`：签名 token 从「锚点 token」换成「真正领起成分的谓词」（助动词→head；CCONJ→并列 conj 目标），
     `constituent`/`spanWords` 用其 `subtree` 计算，`finite_in` 用 `_morph_fin` 统计，支持 `forced_role`。
   - `extract_candidates`：比较从句内部谓词跳过；句读分支接 `_clause_anchor_info`；`than` 锚点；谓词兜底锚点区分 `is_spine`（root/硬）
     与普通谓词（plain），助动词起首的从句按从句 dep/层级立项（G5 `was released`）。
   - `_noun_atoms`：并入 `doc.ents`、`FIXED_PHRASES`、`doc.noun_chunks`。
2. `tools/vstf-service/README.md`：新增「S14：spaCy 既有信号清单」表（信号 → 用途 → 落点）与设计约束；
   `score` 校准 AUC 说明更新为 0.88。

评估脚本在 `temp/s14-eval.mjs`（统一口径），逐轮快照 `temp/s14-baseline.txt` / `after1..10.txt` / `final.txt`。

## 三、验证

### 3.1 指标对比（同一脚本 `temp/s14-eval.mjs`，真实 8765 服务 + `planVstfLines`）

| 指标 | S13 基线 (`451f6b1`) | S14 终态 | 变化 |
|---|---|---|---|
| 金标边界召回 | 60/61 = 0.984 | **60/61** | 持平（仍仅缺 `above the fireplace`） |
| 金标层级一致 | 13/13 | **13/13** | 持平 |
| `score` AUC（61 正 / 110–109 负） | 0.8626 | **0.8758** | **+0.0132** |
| 金标断点：sense / layout | 57 / 53 | **66 / 46** | 结构选点 +9，版式兜底 −7 |
| 金标污染 / 最长行 / 1 词行 / 裸尾 | 0 / 7 / 0 / 0 | 0 / 7 / 0 / 0 | 持平 |
| 真机语料行数 / 词均 / 最长 | 121 / 4.18 / 10 | 123 / 4.11 / 10 | +2 行，均长更短 |
| 真机语料 sense / layout | 57 / 56 | **66 / 49** | 结构选点 +9 |
| 真机语料污染 / 1 词行 / 裸尾 | 0 / 0 / 0 | 0 / 0 / 0 | 持平 |

### 3.2 11 个信号场景（修复前 → 后，`temp/s14-baseline.txt` vs `temp/s14-final.txt`）

| 场景 | S13 | S14 |
|---|---|---|
| G2 插入语 | `having reviewed all the evidence` L0 | **L1**（从句锚点 + subtree 层级），`decided` 仍 L0 |
| G5 倒装 + 助动词从句 | `was released` L0 | **L1**（`was`→从句 `released`，`cstart` 无候选时立项） |
| than 比较从句 | 3 行：`than the specification` / `required last year.` L1 | **2 行**：`than the specification required last year.` L1 |
| 无逗号并列分句 | 2 行：`He arrived and she left` | **3 行**：`He arrived` / `and she left` / `without saying a word.` |
| 固定短语 / 实体 / 名词块 | `atoms=[]` | 11 个场景全部产出原子块（`because of`、`according to`、`New York Times`、`the European Commission`、`the final report` 等） |
| G4 / G6 / G7 / G8 / 倒装单句 | 原样 | 行与层级不变（无过切） |
| G5 `did the public / realize ...` | L0 / L0 | 不变（倒装两锚点避免 `Seldom` 1 词碎片） |

### 3.3 门禁

- `bash scripts/gate.sh fast`：typecheck、试构建 378683 字节、产物合法性全过
  （日志 `temp/gate/fast-20270101-212029.log`）
- `bash scripts/gate.sh full`：**27 用例 / 1070 断言 / 0 FAIL / 37.6s**
  （日志 `temp/gate/full-20270101-213044.log`）
- 客户端 `src/` 零改动；试构建产物与线上 `.obsidian/plugins/english-reading/main.js` sha256 完全一致
  （`3f5d60f3…`），本轮**无需重新部署**，服务端改动由守护进程加载 `tools/vstf-service/server.py` 即生效

### 3.4 CDP 真机（`english-reading-visual-test.md`，整窗重载 + 清缓存）

- 重载后引擎=服务；采集 **123 行**，`temp/s14-cdp-compare.mjs`：DOM 与离线复算 **123/123 逐行一致**；
  断点 sense **66** / layout **49** / other 0
- `temp/s11-cdp-pollution.mjs`：layout 抬升层级 **0**、`bad=[]`
- 相对 S13 真机（121 行）：100 行完全相同、44 行变更，主要改善：
  - `that he` / `had built slowly lost its focus.` → `that he had built` L1 / `slowly lost its focus.` L0
  - `the final decision` / `about the new production line` / `was postponed` L2 → **L0**（`Although` 从句作用域不再污染主句）
  - `would be expanded` / `to include ...` L2 → **L1**（回到了 that 从句自身层级）
  - `without me, or you can wait` → `without me,` / `or you can wait`（并列分句另起一行）
  - `to evaluate ...` / `and to present ...` L1 → **L2**，`and they must defend the project` L1 → **L0**
  - `since then still carries heavy traffic.` → `since then` / `still carries heavy traffic.` **L0**
  - `had used a cheaper material` L0 → **L1**、`than the specification required.` L0 → **L2**
  - `A plan ... criticized / by residents will be reviewed again / in May.` → `… by residents` / `will be reviewed again in May.`（主句谓语回落 L0）
- 已知权衡（记录、不改）：`who stayed behind` + `cleared the road.` 两行合并为 6 词一行
  `who stayed behind cleared the road.`（L1）—— 该句主语 6 词触发主谓分界锚点在 `cleared`，与关系从句锚点相距不足 min 词，硬锚点优先；
  行仍在 6 词窗口内且无裸尾，金标召回不受影响。

## 四、成本与边界

- 零新依赖、零新语料、零模型升级（仍 `en_core_web_sm` 3.8.21）；纯 `server.py` 逻辑，解析次数不变（仍一次 `nlp(text)`）
- v3 契约字段与语义不变（`offset/dep/kind/level/hard/root/strength/span/score/constituent/spanWords/levelRole`），客户端零改动
- 未触碰金标注解与门禁断言（1070 条不变），无禁用文件改动（`src/`、`styles.css`、`manifest.json`、测试笔记正文均未动）
- 遗留：金标唯一漏召回仍是 B2 `above the fireplace`（hang 后置于地点状语、非候选结构，S11 起即如此），属 v3 契约外启发式范畴，未在本轮扩大改动面

## 五、证据

- 评估与快照：`temp/s14-eval.mjs`、`temp/s14-baseline.txt`、`temp/s14-after1..10.txt`、`temp/s14-final.txt`、`temp/s14-fn.mjs`（漏召回检查）
- spaCy 信号导出：`temp/s14-spacy-signals.py`、`temp/s14-signals.txt`
- 场景与单句调试：`temp/s14-debug-one.mjs`、`temp/s14-debug-para.mjs`、`temp/s14-debug-gold1.mjs`、`temp/s14-parse-para.py`
- 真机：`temp/s14-cdp-reload.mjs`、`temp/s14-cdp-visual-force.json`、`temp/s14-cdp-compare.mjs`、`temp/s14-cdp-diff.mjs`、`temp/s14-offline-diff.mjs`
- 改动前备份：`temp/backup_S14/{server.py,vstf.ts}`
