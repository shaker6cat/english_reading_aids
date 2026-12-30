---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_e3c27041034611f29b6352540072b1e8
    ReservedCode1: 6pwpR7rGdK1TRtVpqFhgntbJ+jJo+T6jRDbruyXGnBmcNOQ56JVA7dY2De4DogkuQk2PgeLrqK7JFSjBvk40lpdIWwfMSWIPa3iOLOVVsMNgeVl0SRxA1u42DiZC9nBiZ2Us0wWFFjjsqHx+t/gHJQqjz/Njy5IAlCWxQQxZ4ZrcCnny6t3Z+S6VFqU=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_e3c27041034611f29b6352540072b1e8
    ReservedCode2: 6pwpR7rGdK1TRtVpqFhgntbJ+jJo+T6jRDbruyXGnBmcNOQ56JVA7dY2De4DogkuQk2PgeLrqK7JFSjBvk40lpdIWwfMSWIPa3iOLOVVsMNgeVl0SRxA1u42DiZC9nBiZ2Us0wWFFjjsqHx+t/gHJQqjz/Njy5IAlCWxQQxZ4ZrcCnny6t3Z+S6VFqU=
---

# S9：spaCy 意群切分算法打磨（v0.4）

日期：2026-12-29
范围：`tools/vstf-service/server.py`（服务端候选）＋ `src/lib/vstf.ts`（客户端断点规划）＋ 回归用例
状态：已部署真机验证（Obsidian 1.16.2 / Electron 45.3.4，状态栏「引擎：服务」）

## 一、输入：架构师对 v0.3 真机截图的 4 项诊断

| 编号 | 问题 | 期望 |
| --- | --- | --- |
| 1 | `of hope; who expect` 分号未强制断行 | `of hope;` 断行，`who expect` 起新行 |
| 2 | `by the morrow, attend` 主句核心谓语被挂在从句尾部 | `attend` 领起新行并回退到主干层级 |
| 3 | `Rasselas, Prince / of Abyssinia.` 同位语被凑字数拆开 | `Prince of Abyssinia.` 完整成行 |
| 4 | `his course—whose bounty…` 破折号未断、单行 11 词 | `begins his course—` 断行 |

v0.3 已用硬标点（`; : — –`、逗号后关系代词）、原子名词块、主干锚点三项把上述 4 点修掉（上一轮门禁 759 断言）。本轮解决的是**遗留的长行**：v0.3 上仍存在 `in whose dominions the father of waters begins his course—`（10 词）等 23 处超 6 词行。

## 二、根因（都来自「候选稀疏」，不是字符长度凑行）

1. **谓词的子树起点不等于谓词自身**：`in whose dominions … begins` 中 `begins` 的子树最小 token 是 `in`，与父成分起点重合后被去重，`begins` 这个真正边界没有候选。
2. **助动词被 dep 白名单过滤**：`had deposited` 的 `had` 是 `dep=aux`，不进候选；`deposited` 是 `VBN` 不在限定动词集，于是 `in which a long race of monarchs had deposited their treasures.`（11 词）无任何断点。
3. **PP 的子树起点被量词拉到短语最前**：`raised about thirty paces above the surface…` 中 `above` 的子树含 `about thirty paces`，候选落在 `about`，`above` 这个真正短语边界消失 → 10 词长行。
4. **谓词后的长宾语没有句法起点**：`pours down the streams of plenty` 里 `streams` 是 `pobj`，不在白名单 → 8 词只能整行。
5. **行尾裸功能词**：候选落在助动词之后的主动词时，上一行以 `will` / `should` / `to` 收束；客户端 `marker === 'plain'` 的候选曾一并豁免行尾检查，`dep=chunk` 归入 plain 后直接漏检。

## 三、本轮改动

### 服务端 `tools/vstf-service/server.py`

- **兜底锚点一：限定谓词自身起点**（`pos in {VERB, AUX}` 且 `tag in {VB,VBD,VBP,VBZ}`，`dep` 不再参与判断）：解决 `had`/`begins` 类锚点缺失；放在句读分支之后，不覆盖硬断点的 `hard/root` 语义。
- **兜底锚点二：修饰谓词的 PP 自身起点**（`dep == prep` 且 `head.pos in {VERB, AUX}` 且 `idx != _block_start`）：解决 `above` 边界丢失；只放行修饰谓词的 PP，不拆名词内部 PP。
- **兜底锚点三：名词块（NP）起点**（遍历 `doc.noun_chunks`，`len >= 2`、root 为 NOUN/PROPN/PRON，`dep='chunk'` 由前端按 plain 最劣后计分）：解决谓词后长宾语无断点。两条保护：
  - 宾语性 NP（`dobj/attr/oprd/dative/nsubjpass/csubjpass`）**紧跟其支配谓词**时不作为断点，避免把动词与宾语劈开；
  - NP 起点要求前一 token 是实词（NOUN/PROPN/VERB/ADJ/ADV/NUM），否则上一行会以 `whom` / `was` / `of` 收束。
- **断点不劈助动词链**：后处理把普通候选左移到助动词链起点（`AUX` / `MD` / `TO` / `PART`），硬断点与 root 锚点不参与。
- 新增常量/字段：`Candidate.hard`、`Candidate.root`、`atoms`、`HARD_PUNCT`、`RELATIVE_TAGS`、`CLAUSE_VERB_TAGS`、`ATOM_MAX_CHARS=30`。

### 客户端 `src/lib/vstf.ts`

- `marker === 'plain'` 不再豁免「行尾裸功能词」检查（`dep='chunk'` 与 plain 锚点同样受检）；被丢弃者仍可由 `collect(true)` 以 plain 收回，不会导致候选归零。
- 兜底候选池改为「严格候选 + 放宽候选」，窗口内无候选时就近取最近授权断点（含谓词锚点）。
- 既有 v0.3 机制保留：硬断点豁免 `isLegalBoundary` / 行尾裸词防护、原子块保护、`trunk` 层级归零、服务引擎不走第三松弛通道、不按字符长度发明断点。

### 测试

- `test/cases/f3-service-test.mjs` 新增「7) 真实服务」4 条断言（助动词锚点存在、长关系从句不出现 ≥10 词行、行尾无裸助动词、原子块零破坏），用例内断言 30 → 34。

## 四、离线全篇指标（`测试.md` 9 段，max=6 词）

| 指标 | v0.3 基线 | v0.4 现状 |
| --- | --- | --- |
| 总行数 | 181 | 188 |
| 超 6 词行 | 23 | **4** |
| 单行独词 | 0 | 0 |
| 行尾裸功能词（严格表） | 0 | **0** |
| 硬断点落地率 | 16/16（100%） | **16/16（100%）** |
| 原子名词块被破坏 | 0 | **0** |
| ≤2 词短行 | 12 | 10 |

剩余 4 处超 6 词行均为「原子块 + 硬断点」互斥导致，属可接受：
`which entered a dark cleft of the mountain`(8)、`to fill up the vacancies of attention,`(7)、`and as those on whom the iron gate`(8)、`in which a long race of monarchs`(7，原子块)。

## 五、真机验证（CDP，无 GUI 操作）

- 部署 `main.js` 370958 字节，sha256 `2501aa7c627b24a607134ff557977aad7b0ee528c6d5cc5660c62631a94bafcf`。
- `document.hidden === false`，状态栏「阅读增强: custom（F5+F3+F4）｜引擎：服务｜Ｆ3 开」，截图 `temp/real_v04.png`、`temp/agent_verify_v04.png`。
- 主渲染容器实测 156 行 / 742 词 / 平均 4.76 词每行，最大 8 词；层级分布 L0 68 / L1 34 / L2 30 / L3 24。
- 4 项定点核对全部通过：`the phantoms of hope;` 独立成行、`attend to the history of Rasselas,` 独立成行且 `data-rdx-vstf-level=0`、`Prince of Abyssinia.` 完整、`begins his course—` 独立成行。
- 行尾裸功能词（严格表）真机实测 **0 处**；放宽到代词/限定词后 9 处（`…by which it` / `of which it` / `…whether it` 一类），属主语代词收尾，未影响意群可读性。
- 已知限制（沿用旧结论，不修）：阅读视图虚拟滚动，单次快照只覆盖视口内段落（末段在快照中无 `.rdx-vstf-line`）；两窗格同时打开时行数为两容器之和；popout 独立弹出窗 R12/N3/D9/D10 维持 known-limitation。

## 六、门禁与产物

- `PATH="/opt/homebrew/bin:$PATH" ./scripts/gate.sh full`：17 用例 / 763 断言 / 0 FAIL，日志 `temp/gate/full-20261229-131021.log`。
- `npm run build` 成功并自动同步到 `.obsidian/plugins/english-reading/`。
- 服务端备份：`temp/server.v04-anchor3.bak`（锚点三加入前的状态）、`temp/backup/server.py.pre-v03.bak`。

## 七、待办

- 人工项：`Cmd+P` 打印预览目视确认一次（历史遗留，未做）。
- 未提交 git：`M src/lib/vstf.ts`、`M test/cases/f3-service-test.mjs`、`M tools/vstf-service/server.py`、`M PLAN_STATE.json`，等确认后再提交。
- `tools/vstf-service/__pycache__/` 建议加入 `.gitignore`。
*（内容由AI生成，仅供参考）*
