# english-reading 新包（P3/P4 修复）真机回归与证据重采报告

- 测试日期：2026-12-30（CDP 通道，零 GUI 操作）
- 部署包：`main.js` 371 931 字节，sha256 `ee7bbea7267a0101852113e6c55ad1d01835e71836c900d5af78f03b6e113092`，mtime 10:52:53
- 证据目录：`/Users/diessen/Documents/fire_service_certification_exam/english_reading/output/evidence-20261230/`
- 复跑脚本：`evidence-20261230/scripts/r1…r8.mjs`

---

## 1. 新包加载确认

| 检查点 | 实测 | 判定 |
|---|---|---|
| 重启前进程 | PID 3518，启动 09:18:57（早于 main.js 10:52:53） | 旧包，必须重启 |
| 重启命令 | `pkill` + `env -u DYLD_FRAMEWORK_PATH -u DYLD_LIBRARY_PATH -u DYLD_INSERT_LIBRARIES open -na Obsidian --args --remote-debugging-port=9222` | 执行成功 |
| 重启后进程 | PID 98700，启动 **11:59:47** 晚于落盘 10:52:53 | 运行实例为新包 |
| CDP | Protocol-Version 1.3，obsidian/1.16.2 Chrome/156.0.8078.100 | 正常 |
| `/health` | `{"status":"ok","model":"en_core_web_sm","spacy_version":"3.8.21","maxLevel":3}` | 正常 |
| `document.hidden` | `false` | 符合前置条件 |
| 基线状态栏 | `阅读增强: custom（F5+F4）｜引擎：服务`（重启后 F3 会话态归零，符合「F3 不落盘」设计） | 正常 |

---

## 2. 引擎切换一致性（原 P3）

### 2.1 四条路径逐次核对

| # | 路径 | 触发方式 | 状态栏引擎 | 内部 chunkEngine | 主窗格行数 | 一致 |
|---|---|---|---|---|---|---|
| 1 | 自动探测 | `detectChunkEngine()`（先置 rule 再探测） | 服务 | service | **156** | 是 |
| 2 | 手动重探命令 | `english-reading:rescan-chunk-engine` | 服务 | service | **156** | 是 |
| 3 | 服务不可用降级 | 停服后同一命令 | **规则** | rule | **147** | 是 |
| 4 | 服务恢复 | 服务重启后同一命令 | 服务 | service | **156** | 是 |
| 5 | 直接切引擎（复现原缺陷路径） | `setChunkEngine('rule')` | 规则 | rule | **147** | 是 |

- 行数口径：服务引擎全量渲染 **156 行 / 742 词**；规则引擎全量渲染 **147 行 / 741 词**（同一笔记、同一窗格）。
- 恢复后文本与停服前服务基线**逐行完全一致**（`f3-lines-recovered-v2.json` == `f3-lines-service-v2.json`，True）。
- 服务态与规则态逐行差异 154/156 位，证明两种引擎产物确实不同，行数差异不是渲染巧合。

### 2.2 同刻性（10 ms 粒度采样）

对 `setChunkEngine('rule')` 后 800 ms 内每 10 ms 采样（81 个样本）：

```
t=0ms   engine=service  label=服务  lines=156
t=10ms  engine=rule     label=规则  lines=147
```

- 全程仅出现 2 个稳定状态，**不存在「label=规则 / lines=156」或反向的不一致窗口**（inconsistent_states=0）。
- 结论：P3 修复有效，引擎变更与 DOM 重排在同一次刷新内完成。

### 2.3 附带发现（非缺陷，记录在案）

服务存活时调用 `setChunkEngine('rule')`，部分场景会在随后的渲染链路中按自动升级策略回到服务引擎（r2 观测：2.2 s 后 `engine=service`）；另在停服状态下强制 `setChunkEngine('service')` 时，因规划缓存命中仍能产出服务引擎口径结果（156 行），此时状态栏与画面同样一致。两种行为均不产生文案/画面错位。

证据：`37-v2-f3-service-baseline.png`、`38-v2-setengine-rule-rerendered.png`、`39-v2-rescan-service.png`、`40-v2-autodetect-service.png`、`41-v2-recovered-service.png`、`48-v2-engine-rule-state.png`、`49-v2-final-service-state.png`、`16-f3-degraded-rule.png`

---

## 3. 互斥提示（原 P4）

| 触发场景 | 提示条数 | 提示原文 | 判定 |
|---|---|---|---|
| F5 开 → 请求开 F1 | **1** | `F1 词性高亮不可开启：F5 处于 color 模式时不可用：color 通道被 F5 占用，把 F5 切回 weight 后可手动重新开启。` | 通过 |
| F2 开 → 请求开 F5 | **1** | `F5 仿生阅读不可开启：与 F2（Beeline）互斥：F2 独占 color 通道，两者不能同时开启。` | 通过 |
| F2 开 → 请求开 F1 | **1** | `F1 词性高亮不可开启：与 F2（Beeline）互斥：F2 独占 color 通道，两者不能同时开启。` | 通过 |

- 三种场景均只弹 1 条；文案改为陈述互斥事实（「两者不能同时开启」），不再出现上轮的「不可开启：…已自动关闭」矛盾表述；被拒原因（占用方 + 通道 + 恢复方式）完整可见。
- 被拒后状态正确：`pos`/`bionic` 保持 false，DOM 中对应 span 为 0。

证据：`35-v2-mutex-single-notice.png`、`50-v2-mutex-f2-blocks-f5.png`

---

## 4. 失实证据重采

| 文件 | 原状 | 现状 | 处理 |
|---|---|---|---|
| `f3-rule-lines.json` | 6 315 B / 服务引擎副本（上轮误采） | **147 行 / 741 词**，14:27:46 采集，与 `f3-lines-service-v2.json` 逐行不同（154/156 位差异） | 已覆盖为真实规则引擎数据 |
| `f3-lines-rule.json` | 同上（6 315 B 服务副本） | **147 行 / 741 词**，14:27:46 | 已覆盖 |
| `f3-lines-degraded.json` | 66 行（部分渲染口径） | **147 行 / 741 词**，14:27:46 | 已覆盖为全量规则数据 |
| `16-f3-degraded-rule.png` | 09:33 旧图 | **14:27 重拍**，截图时 `/health` 不可达（停服窗口 14:27:43–14:28:04） | 已重拍 |

- 服务侧对照数据新增 `f3-lines-service-v2.json`（156 行 / 742 词，12:00:57）与 `f3-lines-recovered-v2.json`（156 行 / 742 词，14:28:07），二者内容完全相等，可交叉复核。
- 上轮 `f3-lines-service.json`（73 行 / 335 词）为虚拟滚动下的**部分渲染**快照，非失实但不可作总量口径，本轮以 `-v2` 系列为准，并在报告口径中明确。

文件自洽性核对（mtime / 行数 / 与停服时刻对齐）：

```
f3-lines-service-v2.json   156 行 742 词  12:00:57
f3-rule-lines.json         147 行 741 词  14:27:46   ← 停服窗口内（14:27:43 停服）
16-f3-degraded-rule.png                14:27       ← 停服窗口内
f3-lines-recovered-v2.json 156 行 742 词  14:28:07   ← 恢复后（14:28:04 恢复）
```

---

## 5. 功能回归（单窗格口径，F3 开启）

| 功能 | 实测 | 与上轮对比 | 判定 |
|---|---|---|---|
| F5 仿生阅读 | 743 个 `.rdx-bio-b`；逐词核对 k=min(ceil(len×0.35),4)：**743/743 合规，0 例外**；关闭后残留 0 | 上轮 336（部分渲染），本轮全量渲染 | 通过 |
| F1 词性高亮 | 358 span：名词 210 / 动词 95 / 形容词 46 / 副词 7；关闭后残留 0 | 上轮 156（部分渲染） | 通过 |
| F2 Beeline | 742 个 `.rdx-bl`，379 种渐进色；关闭后残留 0 | 上轮 335 / 250 色 | 通过 |
| F3 意群（服务引擎） | 156 行 / 742 词；层级 L0–L3；与上轮 8 段全量口径（156 行 / 742 词）一致 | 一致 | 通过 |
| F4 专注遮罩 | 关：8/8 段 visible；开：2 段 visible、6 段 hidden | 行为一致 | 通过 |
| 状态栏组合文案 | 依次实测 `custom（F5+F3+F4）`、`（F1+F3+F4）`、`（F2+F3+F4）`、`（F3+F4）`、`（F3）` — 与实际开关严格对应 | — | 通过 |

证据：`42-v2-regression-baseline.png`、`43-v2-regression-pos-on.png`、`44-v2-regression-beeline-on.png`、`45-v2-regression-focus-off.png`、`46-v2-regression-focus-on.png`、`47-v2-final-restored.png`、`51-v2-restored-baseline.png`

---

## 6. 环境还原

| 项 | 结束状态 |
|---|---|
| `data.json` | `features{bionic:true,focus:true,beeline:false,pos:false,chunk:true}`、`chunk{max:6,min:2,gap:0.8em,engine:rule}`、`bionic{0.35,color,4,1}`、`focus{0.45,progressive,disableInEditor}`、`preset=custom` — 与进入时基线逐字段一致 |
| spaCy 服务 | 停服窗口 14:27:43→14:28:04（21 s），已恢复；`/health` = ok |
| F3 会话态 | 开启（不落盘，符合设计） |
| 引擎残留 | 已回切 service（`49-v2-final-service-state.png`） |
| 笔记 | 未修改 |

---

## 7. 结论

| 项 | 结论 |
|---|---|
| 新包加载 | 通过（PID 98700 / 11:59:47 > mtime 10:52:53） |
| P3 引擎切换一致性 | **修复通过**，四条路径 + 直接切引擎共 5 种状态全部文案与画面同刻一致，10 ms 采样零不一致窗口 |
| P4 互斥提示 | **修复通过**，三种触发场景各 1 条提示，文案无矛盾，原因完整 |
| 证据重采 | 完成，规则侧 3 个 JSON + 1 张截图已用真实停服数据覆盖，时刻与内容自洽 |
| 功能回归 | 五项功能均未退化 |
| 遗留 | 规则引擎切分算法缺陷（上轮 P1 硬断点漏断、P2 超长行）仍存在，本轮 147 行数据可直接作为该缺陷的复现语料，按项目安排最后处理 |

---

## 8. 复现步骤

```bash
NODE="/opt/homebrew/bin/node"; cd evidence-20261230/scripts
$NODE r1.mjs        # 基线 + 互斥 + 粗回归
$NODE r2.mjs        # 三路径一致性（需 F3 已开启）
launchctl bootout gui/$(id -u)/com.diessen.vstf-syntax-service      # 风险操作，需确认
$NODE r3-degrade.mjs degrade   # 降级取证 + 重采 rule JSON + 重拍 16-*.png
$NODE r4-stale.mjs             # 停服下强制切服务，验证缓存/降级一致性
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.diessen.vstf-syntax-service.plist
$NODE r3-degrade.mjs recover   # 恢复路径
$NODE r5.mjs ; $NODE r6-transient.mjs ; $NODE r7-final.mjs ; $NODE r8-mutex2.mjs
```
