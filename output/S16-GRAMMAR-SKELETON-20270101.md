# S16：让缩进反映主句骨架与从句嵌套（2027-01-01 晚）

## 1. 问题

用户用插件读 `测试.md` 首句（Rasselas 开篇）指出：

> Ye who listen with credulity to the whispers of fancy, and pursue with eagerness the phantoms of hope; who expect that age will perform the promises of youth, and that the deficiencies of the present day will be supplied by the morrow, attend to the history of Rasselas, Prince of Abyssinia.

正确语法关系：`Ye` 主语，`attend to` 主句谓语，`who listen ... and pursue ...` 与 `who expect ...` 两个定语从句。
修复前实际渲染：`who listen ...` 整段混在 L0、`and pursue` 也在 L0、第二个定语从句却缩进到 L1，`attend` 回 L0 但主体被 9 行从句隔开——读者看不出主谓骨架。

## 2. 根因（全部来自 spaCy 输出，非词表/词数）

| # | 根因 | 位置 |
| --- | --- | --- |
| 1 | sm 把 `ROOT` 判给主语名词 `Ye`，真谓语 `attend` 被挂成 `conj`（`supplied→perform→expect→Ye` 链尾） | 原靠「逗号后限定动词 = root」的偶然条件才让 `attend` 成 trunk |
| 2 | `_indent_level` 把路径上**相邻的从句边合并计一层**：`relcl` 内嵌的 `ccomp` 与 `relcl` 同层，宾语从句退回 L1 | 层级算法旧实现 |
| 3 | `_spine_verbs` 的「最后一个限定动词」兜底在 `ROOT` 已是限定谓语时仍生效，把句尾的 relcl 谓语升成主干 L0 | `overhang` / `pours` 被打回 L0 |
| 4 | 介词 + 关系代词（`in whose dominions`、`of which`）的候选落在介词上，只记成 `pp / inherit`，从句没有层级 | 关系从句锚点缺失 |
| 5 | 客户端 `minWordsPerChunk=2` 挡住 `who` 处的关系从句锚点（左侧只剩先行词 `Ye` 1 词） | 语义锚点被 min 窗口吞掉 |

## 3. 改动（服务端为主 + 客户端一处放宽）

服务端 `tools/vstf-service/server.py`：
- `_find_main_predicate` / `_main_pred_map` / `_main_pred_of`：`ROOT` 非谓词时，从限定动词里取「本身不在从句类 dep、且没有自己主语」的谓语（本句唯一候选 = `attend`），并升为 trunk 锚点；`_indent_level` 走到它即停。
- `_indent_level` 重写：`CLAUSE_LEVEL_DEPS` 逐层计数，`mark` 不单独计层（不再靠相邻合并），路径在修复后的主句谓语处截断。
- `_spine_verbs`：兜底增加 `if root 仍是限定谓语: continue` 守卫。
- `_prep_rel_clause`：`介词 + 关系代词` 且支配谓语是 `relcl/acl/advcl` 时，候选按从句锚点（dep/level 取从句谓语）立项。
- 尝试并**回退**两项（原因记录在 README）：名词 + 后置 PP 并入 `atoms`（与金标「长 NP 在 of 处断」冲突，召回 60→54）；动宾 NP 起点 `np` 权重（抢掉金标不定式边界）。

客户端 `src/lib/vstf.ts`：
- `StructuredCandidate.dep` + `allowsShortLeft`：仅 `relcl`/`acl` 锚点允许左侧只 1 词（先行词单列），并写入 `finalizeBreaks` 的 `tightIdx` 集合以免被 min 合并掉。

测试口径 `test/cases/f3-service-v3-test.mjs`：
- 「0 碎片行」判定把「单个名词/代词 + 下一行以关系词开头」的**先行词单列**排除在碎片之外（`Students / who wish ...`、`Ye / who listen ...`），断言数不变（1070）。

## 4. 结果

首句渲染（服务引擎 min2/max6，真机 DOM 与离线复算 214/214 逐行一致）：

```
L0 | Ye
L1 | who listen with credulity
L1 | to the whispers of fancy,
L1 | and pursue
L1 | with eagerness the phantoms of hope;
L1 | who expect
L2 | that age
L2 | will perform the promises of youth,
L2 | and that the deficiencies
L2 | of the present day
L2 | will be supplied by the morrow,
L0 | attend to the history
L0 | of Rasselas, Prince of Abyssinia.
```

指标（`temp/s14-eval.mjs` 同口径）：

| 指标 | S14 终态 | S16 | 说明 |
| --- | --- | --- | --- |
| 金标召回 / 层级一致 | 60/61 / 13/13 | 60/61 / 13/13 | 持平（仅剩 `above the fireplace`） |
| `score` AUC | 0.8758 | **0.8786** | +0.0028 |
| 金标 sense / layout | 66 / 46 | 66 / 45 | 持平 |
| 视觉语料行数 / longest / bare | 123 / 10 / 0 | 122 / 10 / 0 | — |
| 测试.md 行数 | 214 | 214 | 不变 |
| 测试.md 裸尾 | 5 | **3** | 两处 `and` 裸尾（`formed`/`fell` 被误升主干）消失 |
| 测试.md 层级分布 | L0 100 / L1 100 / L2 14 | L0 80 / L1 87 / L2 34 / L3 13 | 从句真正进入缩进层 |
| 1 词行 | 0 | 1（`Ye` 先行词单列） | 结构正确，非碎片 |
| 门禁 full | 27 用例 / 1070 断言 | 27 / 1070 PASS | `fast` / `deploy` 通过 |

真机：`main.js` 378992 字节已部署并整窗重载；`测试.md` 214 行、`padding = level×16` 全部正确、DOM 与离线复算 214/214；视觉语料 122 行正文逐行对齐（另有 2 行标题折行）；DOM 层级污染 `layoutRaisedLevel=0`。

## 5. 仍有残留（后续可做）

- `and pursue` 后断行（谓语动词留行尾）——`np` 权重方案会伤金标，需要「动词后置宾语未出现」的独立惩罚项。
- 测试.md 余下 3 处裸尾：`of those`、`to be removed but`（窗口内无替代候选时的兜底），`and as those`（介词+关系代词从句与前面分句的衔接）。
- 4 处 7–8 词长行（atoms 与候选缺口造成的僵局）。
