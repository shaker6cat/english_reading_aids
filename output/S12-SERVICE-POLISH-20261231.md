# S12 服务模式剩余优化 · 参数接通、裸尾修复与工程清理（2026-12-31）

## 阶段汇报

- **阶段**：S12（S11 交付后的剩余优化事项推进）
- **结论**：pass。能在本环境闭环的事项全部完成并真机验收；需人工标注 / 外部模型下载的两项给出可执行路径，交由用户裁决
- **核心发现**：`/config` 的 `senseThreshold` / `layoutTargetWords` 是**死配置**（只递增版本号、不影响 `score` 也不影响切块行）；真机裸尾 `to include several regional chapters that` 的根因是高分从句锚点被紧邻 1 词的低分 `trunk` 硬锚点在近邻合并里挤掉

## 一、改动

| 文件 | 改动 |
|---|---|
| `tools/vstf-service/server.py` | `/candidates` 的 `meta` 与 `/health` 增加 `senseThreshold` / `layoutTargetWords`，把 `/config` 参数真正下发给客户端 |
| `src/lib/vstf.ts` | ① `runtimeServiceConfig` 运行态参数（默认 0.45 / 6），`applyServiceParams()` 统一消费 `/health` 与 `meta`；`planStructuredBreaks` 的语义锚点阈值、`deriveServiceLevels` 的 sense 判定改读运行态；② `layoutTargetWords` 作为 `maxWordsPerChunk` 上界（`effectiveSettings`，客户端滑块可更紧）；③ 缓存键加入参数指纹 + `applyConfigStamp()`，配置热更新后旧规划缓存失效；④ **锚点冲突消解**：仅在 hard 会留下裸功能词行尾、且邻近语义锚点分数明显更高时，把断点吸附到高分锚点（不删断点，保住召回）；⑤ 关系词并入 `NO_LINE_END_WORDS`，与并列连词同样「必须领起新行」 |
| `tools/vstf-service/README.md` | 补 `PUT /config` 的 `{"patch":{...}}` 格式、参数下发/缓存失效说明、A/B/C 实测对照 |
| `.obsidian/plugins/english-reading/data.json` | 删除 `chunk.gap` / `chunk.engine` 两个死字段（备份 `temp/backup_S12/data.json`）；运行态引擎唯一来源为 `/health` 探活，与状态栏口径一致 |

## 二、实证（有对照，非凭直觉）

**1. 配置扫描**：对同一段落以 `overrides` 扫描，`senseThreshold=0.2/0.9`、`layoutTargetWords=4/9` 的 `scoreDiff=0/24`、`lineDiff=0/18`；只有 `score` 权重改变服务端判别分（`score.kind.clause=0.9` → 5/24，`score.subtree=0.3` → 15/24）。结论：S11 的 `/config` 只有打分权重生效，两个阈值是纸面配置。

**2. 裸尾根因**：`off=391` 是 `that had previously operated` 从句起点（`clause` / score 0.850 / levelRole clause），`off=396` 是紧邻 1 词的 `trunk` 硬锚点（score 0.430）。`finalizeBreaks` 的「距离 < min 词时硬断点优先」让 396 覆盖 391，断点落在关系代词 `that` 之后 → 裸功能词行尾。

**3. 保守修复胜出**：第一版「删掉被高分锚点覆盖的 hard」造成门禁回归（金标召回 60/61→59/61、第一节阶梯与主干回落失败）。改为「只在会留下裸尾且邻近锚点分数明显更高时**吸附位置**，不删断点」后，27 用例 / 1070 断言全绿。

**4. 参数接通 A/B/C**（`HttpBreakProvider.sync` 生产链路，同一段落）：

| 配置 | 断点数 | 说明 |
|---|---|---|
| A 默认 `0.45/6` | 17 | 含 391 高分从句锚点，无 396 裸尾断点 |
| B `senseThreshold=0.9` | 16 | 阈值提高，语义锚点减少 |
| C 再 `layoutTargetWords=4` | 20 | 节奏收紧，版式补断增多 |

缓存命中曾挡住热更新，修复后 `sync` 先消费 `/health` 参数并使旧缓存失效。实验结束已重启服务还原 `v3.0 / 0.45 / 6`。

## 三、效果（同一份真机语料 english-reading-visual-test.md）

| 指标 | S11 | S12 | 说明 |
|---|---|---|---|
| 真机裸功能词行尾 | 3 | **2** | 消失的是版式裸尾 `...chapters that`；余 `who stayed behind` 是语义锚点行尾、`in May.` 是评估词表大小写误判（`may`） |
| 真机行数 / 词数 / 均长 / 最长 / 碎片 | 122 / 512 / 4.20 / 10 / 0 | 122 / 512 / 4.20 / 10 / 0 | 不回退 |
| 断点 sense / layout | 51 / 61 | 52 / 60 | 一个 layout 升格为 sense |
| **layout 抬升层级（阶梯污染）** | 0 / 61 | **0 / 60** | 核心红线守住 |
| DOM ↔ 离线生产链路复算 | 120 / 120 | **120 / 120** | 逐行一致 |
| 金标召回 / 语言学层级 | 60/61、13/13 | 60/61、13/13 | full 门禁断言守住 |
| 门禁 | 27 用例 / 1070 断言 | 27 用例 / 1070 断言 | fast / full / deploy 全 PASS |
| 线上 `main.js` | 377 682 | **378 670** | 部署完成 |
| `/config` 参数 | 死配置 | **真正驱动选点** | A/B/C 实证 |
| `data.json` chunk | 含 `gap` / `engine` 死字段 | 仅 min / max | 状态栏唯一口径 = 探活 |

真机验收：整窗重载后 `engine=service`、`settingsChunk` 仅 `{maxWordsPerChunk:6, minWordsPerChunk:2}`、状态栏「引擎：服务」；122 行 padding 严格 `level×16`；`sense=52 / layout=60`、layout 抬升 0；运行时 0 报错。

## 四、剩余事项最终状态

| 事项 | 涉及算法 | 状态 |
|---|---|---|
| ④ 版式补断裸尾打磨 | 是（节奏层） | **已完成**（本阶段），无需改 `/config` 默认值即消除 |
| ③ `chunk.engine` / `gap` 死字段与状态栏口径 | 否 | **已完成**，data.json 清理 + 口径统一 |
| ⑥ 变更未提交 git | 否 | **已完成**（07afaec / 9b0f714 / d3da89e，已 push） |
| ⑤ 重载后 9s 探活竞态 | 否 | **登记为已知限制**：`chunkEngine` 初值 rule + `void detectChunkEngine()` 异步升级，是「服务不可用不阻塞阅读」的设计权衡；本次真机 9s 已显示服务、未复现。零短暂显示的唯一干净方案是 onload `await detect`（启动阻塞 ≤1.2s），需用户裁决 |
| ① 金标 61→几百条 + 轻量打分器 | 是（数据/评估层） | **需人工标注，不擅自回填**：61 条 LR 交叉验证 AUC 0.650 证明数据量不足。路径见下 |
| ② `en_core_web_md/trf` 或自定义从句组件 | 是（解析层） | **需下载模型**：当前环境仅 `en_core_web_sm`；md ≈ 40MB、trf 需 torch 且体积大。路径见下 |

### ① 金标扩容的可执行路径

`test/cases/f3-gold-standard.mjs` 是人工语言学标注（逐句判断起首词 offset，刻意不按算法推演），不能由脚本生成冒充金标。建议：

1. 从 `测试.md`（9 段）、`english-reading-visual-test.md` 其余段落、`test/cases/f3-snap-test.mjs` 的 16 句语料导出候选边界清单（offset + 词 + `score` + `kind` + `levelRole` + 前后文），每批 50 条人工复核；
2. 复核结果**单独建集**，与 61 条人工金标分开评估，避免污染 AUC 口径；
3. 累计到几百条再重跑 leave-one-block-out LR；若 AUC 超过单特征 `sub_len`（0.790）与当前结构化先验（0.868），才考虑训练轻量打分器替换先验；
4. 全程用新接通的 `/config` 扫参数出对照表，用 `f3-service-v3-test` / `f3-service-gold-test` 守住召回、层级、阶梯污染与体验红线。

### ② 模型升级的可执行路径

```bash
$HOME/miniconda3/envs/vstf-service/bin/python -m spacy download en_core_web_md
VSTF_SPACY_MODEL=en_core_web_md ./start.sh    # 另起端口做 A/B，不替换默认服务
```

对比口径：同一批金标的候选覆盖（61/61）、`_spine_verbs` 主干误判数、`score` AUC、真机逐行差异；再决定是否替换 `_spine_verbs` 启发式。`trf` 需要 torch，收益与体积/延迟需单独评估，不建议直接上生产。

## 五、证据

`temp/s12-config-scan.mjs`（死配置扫描）、`temp/s12-cand-detail.mjs`（裸尾候选明细）、`temp/s12-verify.mjs`（全量体验）、`temp/s12-config-ab.mjs`（A/B/C 对照）、`temp/s12-cdp-compare.mjs`、`temp/s12-cdp-visual-force.json`（真机 122 行）、`temp/s11-cdp-pollution.mjs`（阶梯污染）、`temp/backup_S12/`（配置与 S11 证据备份）、`temp/gate/*.log`。

## 六、下一步建议

优先级：扩金标（决定下一轮准确度上限）> 模型 A/B（解析层收益未知）> 探活竞态（仅观感，需权衡启动阻塞）> 状态栏显式展示生效参数（现在 `getVstfServiceInfo()` 已能读到 `senseThreshold` / `layoutTargetWords`，可在状态栏或设置页做只读展示）。每次改动沿用「扫参数 → 门禁守红线 → CDP 真机快照回归」的闭环。
