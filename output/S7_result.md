---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_b8ff76c502cb11f29b6352540072b1e8
    ReservedCode1: qdKMU5X/VKqpO2IXWIQguvto3YKM9IORgSdAdALylSKoTOBU8j7/FbHW+ss9i2M3/1mGut/MIYYZIxomS387HsWTon76ytpph/DClM3tWsseMacBuNRdDH8egJtS/JFtZG56vSn7tSIRgWU1bDpOHKc4zhNppDxJ/EhX/zFfbkBgAiDptB49MLrJe+Q=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_b8ff76c502cb11f29b6352540072b1e8
    ReservedCode2: qdKMU5X/VKqpO2IXWIQguvto3YKM9IORgSdAdALylSKoTOBU8j7/FbHW+ss9i2M3/1mGut/MIYYZIxomS387HsWTon76ytpph/DClM3tWsseMacBuNRdDH8egJtS/JFtZG56vSn7tSIRgWU1bDpOHKc4zhNppDxJ/EhX/zFfbkBgAiDptB49MLrJe+Q=
---

# S7 收口结果与 known-limitation 登记

日期：2026-12-28
项目：Obsidian 插件 english_reading（F3 意群切块）
阶段状态：S7 closed

---

## 1. 本轮交付摘要

| 项 | 结果 |
|---|---|
| 方案 | 第四方案 v0.2：连续 PP 链抬级、单介词不抬级 |
| 实现位置 | `src/lib/vstf.ts` → `deriveLevels()`（第 642 行起，新增 `prevMarker`） |
| 提交 | `69ec970 feat(F3): 连续 PP 链抬级，单介词不抬级`（7 files changed, +440/−280） |
| 门禁 | `./scripts/gate.sh full` → GATE full PASS，17 用例 / 752 asserts / 28.5s / 0 FAIL |
| 真机验证 | CDP（service 引擎）通过，连续 PP 链 0→1→2，单介词承接 1→1，padding = level×16px |
| 构建产物 | main.js 366760 字节，已同步 `.obsidian/plugins/english-reading/` |

---

## 2. 裁决一：Level 3 覆盖阈值接受放宽为 ≥6 句

- 文件：`test/cases/f3-break-snapshot-test.mjs`
- 变更：`level3Rows.length >= 8` → `>= 6`
- 依据：≥6 为第四方案消除缩进虚高后的真实分布，命中原生语料 R5、W1、W2、W3、W4、W5 共 6 句。
- 用户裁决：接受放宽，无需额外硬凑语料（硬凑会扭曲语料代表性）。
- 同步口径：结构断言 `lift = marker === 'nest' || (marker === 'prep' && prevMarker === 'prep')`；`f3-snap-test` S3 改为「两个 of 起首行 level 严格递增」；`f3-overlay-test` prepFlat 改为「差 0 或（前断点为 prep 时差 1）」；`manual-expect` T1–T10 / M1–M4 按新口径重推。

---

## 3. 裁决二：popout 相关 R12 / N3 / D9 / D10 全部不修

**统一口径（对外表述固定为此句）：当前 v1.0 仅支持主编辑区窗口与主窗分屏，暂不支持 popout 独立弹出窗。**

| 编号 | 内容 | 严重度 | 处置 |
|---|---|---|---|
| R12 | popout 场景验收用例 | medium | known-limitation，随 popout 支持取消不修 |
| N3 | 设置页 checkbox 不即时刷新 | low | known-limitation，判据已从门禁剔除 |
| D9 | popout 支持缺失 | medium | known-limitation，v1.0 正式取消 popout |
| D10 | 宿主反向通知订阅 | low | 随 popout 取消一并不修，并入同一口径 |

约束：
- 任何文档不得宣称已支持 popout。
- R12 / N3 判 fail 不构成本阶段阻塞项，门禁不得因此判红。
- 后续恢复 popout 需单独立项。

---

## 4. 裁决三：features.chunk 保持开启并更新基线

- 运行态 `data.json`（`.obsidian/plugins/english-reading/data.json`）保持 `features.chunk = true`。
- 新基线快照：`temp-verify/data.json.baseline-20261228.json`
- 基线内容：

```json
{
 "features": {"bionic": true, "focus": true, "beeline": false, "pos": false, "chunk": true},
 "chunk_engine": "rule",
 "preset": "custom"
}
```

- 旧基线 `temp-verify/data.json.bak`（2026-12-27 18:35）降为留档，不再参与一致性校验。
- 目的：切块默认开启，可直接投入日常英文阅读。

---

## 5. 真机验证数据（service 引擎）

| 行文本 | level | padding-left |
|---|---|---|
| The senior analyst checked all figures | 0 | 0px |
| of the annual report covering sales | 0 | 0px |
| during the last quarterly meeting | 1 | 16px |
| with notes. | 2 | 32px |
| The large garden needs careful work | 0 | 0px |
| during the early spring season months before the first heavy summer storms | 0 | 0px |
| with rain. | 1 | 16px |
| The staff cleaned the whole floor | 0 | 0px |
| after the guests finally departed | 1 | 16px |
| without any further complaints. | 1 | 16px |

判读：
- 连续 PP 链生效：`of`(0) → `during`(1) → `with`(2)
- 单介词不抬级生效：`after`(1) 后接 `without` 保持 1，未升至 2（旧行为会升 2）

---

## 6. v1.0 已知限制总表

| 编号 | 内容 | 口径 |
|---|---|---|
| D9 / D10 / R12 / N3 | popout 独立弹出窗不支持 | 仅支持主编辑区窗口与主窗分屏 |
| R1 | 焦点不随滚动自动推进 | deferred，需重构焦点定位模型，单独立项 |
| R3 | childList 观察器每次变动排一次 rAF，p95 18–19ms | known-limitation，长文档关注，建议 16ms 合并窗口 |
| R4 | SETTLE_MS=120 为实测值 | known-limitation，换机器/文档规模需重校准 |
| D7 | progressive=on 隐藏块保留占位（观感） | known-limitation，不得宣称彻底解决 |

---

## 7. 投产信息

- 生产产物：`.obsidian/plugins/english-reading/` 下 `main.js`（366760 字节）、`manifest.json`、`styles.css`
- 状态机：`english_reading/PLAN_STATE.json`（current_stage = S7，stage_status = closed）
- 剩余人工项：Cmd+P 目视确认打印预览一次
- 调试前置：先读 `output/OBSIDIAN_DEBUG_SOP.md`；CDP 验证前必须确认 `document.hidden === false`
*（内容由AI生成，仅供参考）*
