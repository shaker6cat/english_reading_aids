# S10 服务模式意群切分架构修复报告

- 日期：2026-12-30
- 阶段：S10（承接 `ARCH-REVIEW-SERVICE-CHUNKING-20261230.md` 的 P0/P1 修复方向）
- 方法：服务端 v2 契约改造 → 客户端服务专属规划器 → 人工金标门禁 → `gate.sh full` → CDP 整窗重载真机验收
- 结论：**修复已上线并通过验收**，用户截图第一节复现语言学正确的 L0/L1/L2/L3/L0 阶梯

---

## 一、修复了什么

| 根因（审查报告） | 修复 | 落点 |
|---|---|---|
| ① 候选降级为白名单，6 词窗口才是决策者 | 服务专属规划器：选点按 **strength 降序 → 同强度最靠左**，词数窗口退化为 `[min,max]` 约束，不再进入目标函数；`plain`/`chunk` 不再与 `relcl` 同权 | `src/lib/vstf.ts` `planStructuredBreaks` / `buildStructuredCandidates` |
| ② 服务端 `level` 零消费、单调栈深重算 | 新增 `deriveServiceLevels` 直接采信权威 `level`，**可随成分结束回落**；`deriveLevels` 降级为规则引擎 / v1 契约兜底 | `src/lib/vstf.ts` `deriveServiceLevels` / `planVstfLines` |
| ③ 契约维度不足（无 span / 强度 / 成分类型） | `/candidates` 升级 v2：`span`（成分区间）、`kind`、`strength`、`level`（权威）、`root`（主干） | `tools/vstf-service/server.py` `Candidate` / `_assign_structure` / `_candidate_kind` |
| ③ 小模型 ROOT 误判、主干被埋 | 按句计算 `_spine_verbs`，把中心嵌套长句的主句谓语升级为 trunk 锚点（L0 + hard + strength 4）；修正 `is_root` 兜底覆盖不足 | `server.py` `_spine_verbs` / `extract_candidates` |
| ④ 验证体系无外部真值、评估链路失真 | 建立 61 项**人工语言学金标**（`f3-gold-standard.mjs`）与 P/R/F1 式验收用例；修正 `temp/f3eval/eval.mjs` 的二次吸附 | `test/cases/f3-service-gold-test.mjs`、`test/manifest.json`、`temp/f3eval/eval.mjs` |

**兼容性设计**：候选**不带** `strength` 时（旧服务、T1 测试桩）自动回退 v1 窗口吸附链路；规则引擎完全不改。因此既有 1045 条断言零改动全绿，只新增 12 条金标断言。

---

## 二、修复前后（同一份 7 节压力语料）

| 指标 | 修复前（审查报告） | 修复后 | 说明 |
|---|---|---|---|
| 强语法候选召回 | 25/39 = **64.1%** | 39/48 = **81.3%** | 口径随 v2 契约改为 `strength>=3`（clause/trunk），候选数 39→48 |
| 断点层级与服务端 level 一致 | 30/86 = **34.9%** | 95/98 = **96.9%** | 权威层级取代单调栈深 |
| 最终层级分布 L0/L1/L2/L3 | 35/31/14/**17** | 51/39/20/**2** | 服务端真实分布 26/37/21/2；不再靠栈深封顶伪造 L3 |
| 落在服务候选上的断点 | 86/97 = 88.7% | 98/109 = 89.9% | 断点仍由句法授权 |
| **人工金标边界召回** | 无（快照由实现回填） | **60/61 = 98.4%** | 规则引擎对照 50/61 = 82.0%，服务领先 16.4pp |
| 第一节截图切分 | `The scientist who led the team` / `that discovered …` / `metabolism published her findings.` | `The scientist` / `who led the team` / `that discovered the enzyme` / `which regulates metabolism` / `published her findings.` | L0/L1/L2/L3/L0 |

第二句同构长句同样复现 L0/L1/L2/L3/L0。CDP 真机 41 行与离线真实链路复算**逐行一致**（`temp/s10-cdp-compare.mjs`）。

---

## 三、改动文件

| 文件 | 变更 |
|---|---|
| `tools/vstf-service/server.py` | v2 契约字段与结构计算；按句 `_spine_verbs`；`_assign_structure`；文档字符串更新 |
| `tools/vstf-service/README.md` | 职责边界改写（附 v1 架构问题说明）、API 示例与字段表、层级算法补 v2 权威语义 |
| `src/lib/vstf.ts` | `ServiceCandidate` 扩展；`normalizeCandidates` 解析 v2；`hasServiceStructure` / `buildStructuredCandidates` / `finalizeBreaks` / `planStructuredBreaks` / `deriveServiceLevels`；`planChunkBreaks` / `planSentenceBreaks` / `planVstfLines` 分流；顶部与 provider 注释同步 |
| `test/cases/f3-gold-standard.mjs` | **新增**：7 节语料 + 61 项语言学标注边界（含期望层级）+ 行尾功能词表 |
| `test/cases/f3-service-gold-test.mjs` | **新增**：12 条断言（v2 契约、金标召回、服务 vs 规则对照、截图复现、主干回落、权威层级、可回落、超长行/裸功能词/原子块/文本零损坏） |
| `test/manifest.json` | 登记 `T1-service-gold`，`total_asserts` 1045 → **1057** |
| `temp/f3eval/eval.mjs` | service 分支改为直接用 `/candidates` 原始候选走生产链路（原实现把 `provider.sync()` 的最终断点当候选再吸附一次，dep/span/strength 全丢） |
| `PLAN_STATE.json` | `current_stage=S10` / `closed`，门禁与 `next_action` 更新 |

线上产物：`.obsidian/plugins/english-reading/main.js` 375452 字节（`gate.sh deploy` 已同步）；备份在 `temp/backup_S10/` 与 `temp/backup_deploy_20261230-224248/`。

---

## 四、门禁与证据

```
./scripts/gate.sh fast    PASS  typecheck ✓  试构建 375452 字节 ✓  external 边界 ✓
./scripts/gate.sh full    PASS  26 用例 / 1057 断言 / 36.2s / 0 FAIL
./scripts/gate.sh deploy  PASS  线上 main.js 375452 字节
日志：temp/gate/full-20261230-224045.log、deploy-20261230-224248.log
```

CDP（9222）整窗重载后运行态：`engine=service`、`providerId=service`、`settings.chunk max=6/min=2`、状态栏「引擎：服务」、活动笔记 `english-reading-visual-test.md`、43 行切块（虚拟滚动部分渲染）、padding = level×16 全部正确、层级分布 {0:26, 1:11, 2:4, 3:2}。

证据脚本：`temp/s10-verify.mjs`、`temp/s10-dump-lines.mjs`、`temp/s10-anchors.mjs`、`temp/s10-clause-cands.mjs`、`temp/s10-cdp-verify.mjs`、`temp/s10-cdp-compare.mjs`；采集结果 `temp/s10-cdp-force.json`、`temp/s10-dump-lines.log`。

> 环境事实复核：改 `main.js` 后必须**整窗重载**（`disablePlugin`+`enablePlugin` 在本机是假重载）；重载后 `chunkSession` 清空属设计行为，需重新触发 F3 渲染才有 DOM 切块行。

---

## 五、遗留（未纳入本轮，等用户裁决）

1. **P2 配置死字段**：`data.json` 的 `chunk.engine="rule"` 与 `gap` 仍无消费点；状态栏未显式输出生效 `min/max/候选数/层级来源`。不影响精度，属可观测性。
2. **介词短语链层级**：`INDENT_DEPS` 不含 `prep`，服务端对 B2 多重 PP 全给 L0，阶梯感弱（边界召回已达 98%，层级语义可再打磨）。
3. **小模型误差**：`en_core_web_sm` 的 ROOT 误判由按句 spine 兜底覆盖，换更大模型可进一步减少对启发式的依赖。
4. **变更未提交 git**（等用户指令）。
5. 门禁中 A1 / V1 / F3-SNAP-OVERFLOW 三条已登记缺陷仍复现，属**规则引擎**快照口径，与本轮服务模式修复无关，按双向记账保持"仍复现"状态。
