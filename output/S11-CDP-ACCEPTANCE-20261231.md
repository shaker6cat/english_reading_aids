# S11 服务模式意群切分 · CDP 真机验收（2026-12-31）

## 结论

**全阶段修复已完成，真机验收 PASS。** S0–S8、S10、S11 全部 done/closed，门禁 fast / full / deploy 全绿；
此前唯一缺口「S11 未做 CDP 真机验收」本次补齐。真机证明运行的是 S11 新包、服务 v3 链路生效、
阶梯污染为 0、DOM 与离线生产链路复算逐行一致、运行时零报错。

## 一、环境与前置

| 项 | 实测 |
|---|---|
| CDP | `127.0.0.1:9222`，Protocol 1.3，obsidian/1.16.2 Chrome/156.0.8078.100 |
| `document.hidden` | `false`（渲染正常，符合项目已登记的前置条件） |
| 启动方式 | `ELECTRON_RUN_AS_NODE=1` 是宿主注入变量；`open --args` 不传参、直接二进制启动会因 Electron 沙箱初始化失败导致 GPU 退出。最终以 `env -u ELECTRON_RUN_AS_NODE -u DYLD_* <binary> --remote-debugging-port=9222 --no-sandbox` 后台启动成功 |
| 线上包 | `.obsidian/plugins/english-reading/main.js` 377 682 字节（23:22:27 部署），含 `levelRole` / `spanWords` / `configVersion` v3 特征 |
| 加载方式 | `Page.reload`（`ignoreCache:true`）整窗重载；disable/enablePlugin 是假重载 |
| 服务 | `/health` = contract v3 / configVersion v3.0 / en_core_web_sm / spaCy 3.8.21 / maxLevel 3 |

## 二、引擎与状态消费

- `p.chunkEngine = service`，`p.chunkProvider.id = service`，`probe(true) = true`
- 渲染进程内 `fetch('/health')` 成功（非仅宿主可达）；`GET /config` 返回 v3.0
- 状态栏：`阅读增强: custom（F5+F3+F4）｜引擎：服务`，`F3 开`
- 请求级 `overrides` 通路正常（`/candidates` 返回 meta contract v3、configVersion v3.0、scoreBaselineAuc 0.868），全局配置保持 v3.0 未被污染
- 重载后 9 秒内曾出现 `chunkEngine=rule` / 状态栏「引擎：规则」的探活竞态；执行 `english-reading:rescan-chunk-engine` 后切回 `service`。属既有 30s TTL 探活时序，非本次修复回退

## 三、同语料真机切块（english-reading-visual-test.md，与 S10 同一份笔记）

采集 122 行 / 512 词，层级分布 L0:54 / L1:41 / L2:25 / L3:2，
`padding-left` 严格等于 `level × 16px`（0 / 16 / 32 / 48），无越级、无错位。

第一节阶梯与 S11 报告、S10 截图口径逐行一致：

```
L0 The scientist
L1 who led the team
L2 that discovered the enzyme
L3 which regulates metabolism
L0 published her findings.
```

`which the local fishermen had reported long` 为 L2（S11 修正项落地）。

**与 S10 同位置对照**：43 行中 27 行完全一致；差异里 `#23 of the decline.` 由 L1 → L0，
正是「版式补断不再抬升阶梯」的直接证据；其余多为 S11 断行位置微调引起的整体错位
（例如 `The painting hung` 与 `above the fireplace` 合并为一行），不是层级回退。
S10 当时只采到 43 行属首屏部分渲染，本次 122 行是整篇完整渲染，行数差异不代表算法退化。

## 四、链路一致性与阶梯污染（核心验收）

| 检查 | 结果 |
|---|---|
| CDP DOM 行 ↔ 离线生产链路复算（`planVstfLines` + 真实 `/candidates`） | **120 / 120 逐行一致**（122 行中过滤 2 行视图小节标题） |
| 断点类型 | sense 51 / layout 61 / 其他 0 |
| layout 断点中 level>0 | 36（均为继承上一行 level） |
| **layout 抬升层级（阶梯污染）** | **0 / 61** |
| 运行时 console / exception / log error | **0 条** |

即：真机 DOM 与 S11 设计完全一致 —— 语义断点采信服务端权威层级，版式断点只补节奏、不抬升缩进。

## 五、阅读体验指标（真机 DOM 实测）

| 指标 | 值 |
|---|---|
| 平均行长 | 4.20 词 |
| 最长行 | 10 词 |
| 碎片行（<2 词） | 0 |
| 裸功能词行尾 | 3 |

裸尾 3 条逐条归因：`in May.` 是大小写导致的评估口径误判（`may` 被列入功能词表）；
`who stayed behind` 是 S11 语义锚点硬保底主动选中的高分从句（score 0.80），属语义行尾而非版式凑行；
`to include several regional chapters that` 是版式补断位置不理想，属后续打磨项。
S11 报告的「最长 7 / 裸尾 0」用的是 7 节压力语料，与本次真机语料不同，两组数字不可直接对比。

## 六、证据文件

| 文件 | 内容 |
|---|---|
| `temp/s11-cdp-visual-force.json` | 同语料 122 行 DOM 采集（含 level / padding / 文本 / 状态栏） |
| `temp/s11-cdp-force.json` | 「测试.md」215 行服务引擎采集（另一语料交叉验证） |
| `temp/s11-cdp-compare.mjs` | DOM ↔ 离线复算逐行对照（120/120） |
| `temp/s11-cdp-pollution.mjs` | 断点类型与阶梯污染检查 |
| `temp/s11-cdp-probe.mjs` / `temp/s11-cdp-health.mjs` / `temp/s11-cdp-visual.mjs` | 探活链路、运行时健康、同语料切换采集脚本 |

## 七、遗留（需用户裁决，不属于本次修复缺口）

1. 人工金标从 61 条扩到几百条后再评估轻量打分器（61 条 LR 交叉验证 AUC 仅 0.650）
2. `en_core_web_md/trf` 或自定义从句组件替代 `_spine_verbs` 启发式
3. `chunk.engine` / `gap` 死字段与状态栏口径统一
4. 上述 1 条版式补断裸尾位置，可在扩金标后用 `/config` 扫参数打磨
5. 重载后 9s 内的探活竞态（状态栏短暂显示「规则」）
6. 变更未提交 git
