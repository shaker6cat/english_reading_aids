---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_d58cfd1d045811f2a542525400999e63
    ReservedCode1: HOJe/rGZwH0Ddcz74I1JiGoJ/lXkxVlrO5ND7SmeC2SoEIx+Ar5pKLxCsCyInWf6R8qoVQ6dGim8EiYysZYem3yz8BS8SM6ryWUUOqpYX3gLbNm5BaaT4kPnd1U3hJ7avugQriSImzg1zHqpYzUlZiDNSAZlCYzGEiZjvD1x7VQW6D/Ywit0KwZjVmg=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_d58cfd1d045811f2a542525400999e63
    ReservedCode2: HOJe/rGZwH0Ddcz74I1JiGoJ/lXkxVlrO5ND7SmeC2SoEIx+Ar5pKLxCsCyInWf6R8qoVQ6dGim8EiYysZYem3yz8BS8SM6ryWUUOqpYX3gLbNm5BaaT4kPnd1U3hJ7avugQriSImzg1zHqpYzUlZiDNSAZlCYzGEiZjvD1x7VQW6D/Ywit0KwZjVmg=
---

# english-reading 运行态 / 磁盘 / 设置面板 三方配置一致性核查

日期：2026-12-30　|　Obsidian 1.16.2，插件 english-reading（main.js sha256 ee7bbea7…，运行进程起始 11:59:47）
方式：仅 CDP（端口 9222）读取，未点击、未改任何配置与笔记。

## 一、结论

1. **三处 chunk 参数在字面上完全一致**：`max=6`、`min=2`、`gap=0.8em`、`engine=rule`；面板显示的「每段最少词数 2 / 每段最多词数 6」与之吻合。
2. 但其中 **两个字段不参与运行**：`engine` 与 `gap` 在源码中**零消费点**（`grep` 全量无引用，`gap` 连类型定义都没有）。所以“一致”只对 `min/max` 有意义。
3. **实际生效的引擎不是落盘的 `rule`，而是 `service`**：`settings.chunk.engine` 是死字段，运行态引擎由启动时自动探测决定（`this.chunkEngine`），当前状态栏与 F3 按钮均显示「引擎：服务」。
4. **当前生效参数 = `min=2`、`max=6`、引擎 = service 路径**。不是评估报告里提到的 `4–6`，`data.json` 当前值与 `4–6` 不符（该结论对应的应是更早的文件快照，本文件 mtime 为 14:29:45）。
5. **F3 会话状态与画面不一致（异常）**：当前活动笔记 `english-reading-visual-test.md` 的 F3 账本判定为**未开启**，但 DOM 与画面仍是完整的已切块布局（37 个切块行、段落被隐藏、竖线阶梯存在）。

## 二、三处取值对照

| 项 | 运行态 `plugin.settings.chunk` | 磁盘 `data.json` | 设置面板 DOM | 是否一致 |
|---|---|---|---|---|
| `maxWordsPerChunk` | 6 | 6 | 滑杆 value=6（区间 3–10） | 一致 |
| `minWordsPerChunk` | 2 | 2 | 滑杆 value=2（区间 2–4） | 一致 |
| `gap` | `0.8em` | `0.8em` | 无该控件 | 值一致，但**无消费点** |
| `engine` | `rule` | `rule` | 无该控件 | 值一致，但**无消费点** |
| 运行态实际引擎 `plugin.chunkEngine` | **`service`** | —（不落盘） | —（不显示该字段） | **与 `engine=rule` 不一致，属字段语义不同** |
| F3 会话账本 `chunkSession` | `['测试.md']` | 不落盘 | 按钮「未开启（仅本篇）」 | 与当前活动笔记不符 |
| `preset` | `custom` | `custom` | 状态栏「阅读增强: custom（F5+F4）」 | 一致 |

磁盘快照：mtime `2026-12-30 14:29:45`，size 852，sha256 `c163983265794cc98f9b6f1860ec63adcb69db08e03de9266e2aacfd8ded0a9d`。

## 三、一致性判定

- **运行态内存设置 vs 磁盘：一致**，四个字段逐字相同，不存在「未保存 / 未回写」的差异。面板打开、关闭过程中也未发现回写（面板关闭后重读运行态与磁盘仍为同值）。
- **面板显示 vs 两者：在 `min/max` 上一致**；面板本身不提供 `engine`、`gap` 控件，故这两项无从由界面体现。
- **`engine` 字段的“不一致”不是配置漂移**：源码中 `settings.chunk.engine` 没有任何读取点（`grep -rn "chunk.engine" src/` 为空），运行态引擎在启动时经 `detectChunkEngine()` 写入 `this.chunkEngine`。所以 `data.json` 里的 `rule` 只是历史遗留/默认字符串，**不代表运行口径**，也不会被运行态修正回写。
- **`gap` 同属遗留字段**：`src/lib/types.ts` 中连 `gap` 字段定义都没有，全仓库无渲染消费点，因此 `0.8em` 对行距没有任何作用（此前实测切块行 `marginBottom=0px` 与此吻合，不是 bug 而是该字段本就未接线）。

## 四、实际生效参数结论

用户实际看到的切分结果由以下一套参数产生：

- 词数窗口：`min=2`、`max=6`（`vstf.ts` 的 `normalizeLimits` 会自我修复到 `2 ≤ min ≤ max`，当前值无需修复）
- 引擎：**service**（spaCy 服务 `/candidates` 提供候选断点）
- `gap`、`engine` 两个配置字段不参与

因此评估报告里「用户实际用的是 4–6 词」与当前磁盘/运行态不符：**当前是 2–6**。若 4–6 的结论来自更早快照，需以 `data.json` mtime 之后的实测为准；这一点直接影响 P0「先定配置组合」的取值方向，建议在最终报告里注明确切取值时点。

## 五、当前 F3 状态与实际渲染度量

活动笔记：`english-reading-visual-test.md`（阅读视图，679 词 / 3,362 字符）

| 指标 | 值 |
|---|---|
| `chunkSession` | `['测试.md']` |
| `isChunkEnabledForPath(活动笔记)` | `false` |
| `isChunkEnabledForContainer` | `false` |
| F3 按钮 | `active=false`，title「未开启（仅本篇）｜引擎：服务」 |
| 状态栏 | 「阅读增强: custom（F5+F4）｜引擎：服务」「F3」 |
| `noteContainers` 登记 | `['测试.md', 'english-reading-visual-test.md']` |
| `appliedLabels` / `pendingLabels` | 空 / 空 |
| DOM 切块行 | **37 行**（`.rdx-vstf-line`），整洁文本 174 词 |
| 每行词数分布 | `2:7, 3:2, 4:5, 5:5, 6:17, 7:1`，均值 4.70，最小 2，最大 7 |
| 超 6 词行 | 1 行：`who had been studying the migration patterns` |

补充口径说明：

- 前 4 行（i=0–3）是笔记开头的**中文说明段被切块**（`本笔记用于 English Reading Aids 插件的…` 等），它按空格切分，用 6/2/4/2 词凑出 4 行，会把 `2 词` 桶抬高。剔除后英文正文为 **33 行 / 160 词，均值 4.85，最大 7，超 6 词 1 行**。
- 该笔记 679 词，DOM 仅 37 行 174 词，属**虚拟滚动部分渲染**，行数与分布只代表当前视口区，不代表整篇。
- **超 6 词那 1 行说明当前产物不是 4–6 口径**：`min=4` 下不会密集出现 2 词、3 词行（当前 2 词 7 行、3 词 2 行），故这些行只可能由 `min=2` 产生；同时唯一超限行与既有评估中 service 在 2–6 下的“原子块 6 词 + 前置词”特例一致。

## 六、异常：F3 已判为关闭，画面仍是已切块布局

- 账本、按钮、状态栏三者一致指向「本篇未开启 F3」，`appliedLabels` 为空；但该笔记的 `p` 元素被 `visibility:hidden` 隐藏、切块行与竖线阶梯仍在渲染（见截图 53）。
- 即**会话态与渲染 DOM 脱耦**：状态已回收，布局未拆除。可能原因（本轮未定位）：切换笔记/重建阅读视图时未触发 teardown、`noteContainers` 仍保留该路径的旧容器登记、或切块布局挂在容器上而回收逻辑按会话 key 判断。
- 由此带来的风险：**F3 显示关闭时用户仍看到切块效果**，会让“关闭 F3 后是否真的干涉阅读”这类回归结论失真；也会让按参数反推产物归属的取证变复杂。
- 该异常不属于本轮配置核查的结论范围，建议登记为独立缺陷项（渲染回收类），复现路径：在已开启 F3 的笔记上切到另一篇并关闭/切换会话后观察。

## 七、取证方式与证据

- `temp/c1-config.mjs`：读运行态 `settings.chunk`、`chunkEngine`、`chunkSession`，与磁盘同源比对；打开设置面板按 `openTabById('english-reading')` 读取 35 个 `.setting-item` 的控件值与描述文案，随后 `close()`。
- `temp/c3-leaves.mjs` / `c4-state.mjs` / `c5-dump.mjs`：按 leaf 遍历容器、账本与 DOM 切块行，导出行级词数与配置快照。
- 需说明：读取面板 DOM 时通过应用 API `app.setting.open()` / `openTabById()` / `close()` 打开并关闭了设置界面（未点击任何控件、未改动任何值），`data.json` sha256 全程未变。若要严格零 UI 介入，应在面板已打开时再采集。
- 证据文件：
  - `evidence-20261230/52-settings-panel-chunk-controls.png`（面板分块控件）
  - `evidence-20261230/53-f3-current-render.png`（F3 判为关闭但仍切块渲染）
  - `evidence-20261230/54-config-runtime-dump.json`（运行态配置 + 37 行逐行词数与文本）

## 八、局限

- 未做写入侧验证（不可修改配置），「未保存 / 未回写」类差异只能以内存与磁盘同值为证据排除，不能排除“曾经短暂不同步”。
- 活动笔记为 679 词版本，与评估报告所用 880 词 `测试.md` 不同，度量不可直接对比。
- 面板无 `engine`/`gap` 控件，二者只能从源码与运行态判定，无法由界面交叉验证。
*（内容由AI生成，仅供参考）*
