---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_bead90b9027111f29b6352540072b1e8
    ReservedCode1: TOGLWTTP1UVX4DM1kQLDTIc9sWdbLQZeWTFjQj+AWT1sIoHK+dxYNAYFqho6nYcsOooSb+21d603cKFRsWqcZWBR2U7NN+KAnYF7/hB8johjLd9m52ftsw70N0XcaguLLF+Nr8Zl0c7Q3J2WN5G7QOA9FHlZ7TeDs31bqAsKqbBFNzAzdTTykRMbzTc=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_bead90b9027111f29b6352540072b1e8
    ReservedCode2: TOGLWTTP1UVX4DM1kQLDTIc9sWdbLQZeWTFjQj+AWT1sIoHK+dxYNAYFqho6nYcsOooSb+21d603cKFRsWqcZWBR2U7NN+KAnYF7/hB8johjLd9m52ftsw70N0XcaguLLF+Nr8Zl0c7Q3J2WN5G7QOA9FHlZ7TeDs31bqAsKqbBFNzAzdTTykRMbzTc=
---

# D7 修复与验收报告（方案 A：务实目标）

- 日期：2026-12-28
- 目标文件：`english_reading/src/features/focus.ts`
- 决策依据：`output/D7_decision_brief.md`（选项 3）、`output/D7_patch_audit.md`（M1–M5 修订稿 + S1–S5 建议）
- 结论：**白屏与整屏文字丢失已消除；焦点随滚动自动推进未改善，按 known-limitation 记录**

---

## 一、目标与边界

用户选定「务实目标」：消除阅读模式下滚动导致的整屏白屏与文字丢失，保留 D7 的 known-limitation 记录，不追求焦点随滚动自动推进。

硬约束（全部遵守）：
- `styles.css` 零改动（sha256 `4347c261334e4c1dbb24189f08081d3976fc65bc096f5fea2a691f808bc0b8d3` 未变）
- 不改 F4 的 CSS 变量语义、`disableInEditor`、STAGE 5 排队逻辑、`src/lib/mutex.ts`、`src/lib/segment.ts`、`manifest.json`、测试笔记正文
- 无 git 版本回退，改动前已备份 `temp/backup/focus.ts.pre-D7.bak`（17868 字节，与改前源文件 sha256 一致）

---

## 二、代码修改清单（6 处，仅 `src/features/focus.ts`）

| # | 位置 | 内容 | 对应审计项 |
|---|---|---|---|
| P1 | `:87-89` | `FocusState` 新增 `settle: ReturnType<typeof setTimeout> \| null`、`observer: MutationObserver \| null` | 草案补丁点 1 / S2 |
| P2 | `:423-424` | `createState` 字面量补 `settle: null`、`observer: null` | 草案补丁点 1 |
| P3 | `:324-348` | 新增 `hasVisibleRoleInViewport()`：按 `view.innerHeight`（取法与 `resolveInitialIndex` 一致，`<=0` 时保守返回 true）判定 focus/peek 是否在视口内，不缓存 rect | **M1** |
| P4 | `:350-359` | 新增 `ensureVisibleFocus()`：无可见角色块时先 `state.roles.clear()` + `state.peeks.clear()`，再 `resyncBlocks` + `paint(resolveInitialIndex)` | **M2（核心修复）** |
| P5 | `:361-383` | `SETTLE_MS = 120` + `scheduleSettle()`：**debounce**（先 cancel 旧计时器再排程），回调内先置 `state.settle = null` 再自检 | S1 / S5 |
| P6 | `:395-399` | `schedulePaint` 的 `resyncBlocks` 分支与 `paint()` 之后各调用一次 `scheduleSettle(state)` | 草案补丁点 3 |
| P7 | `:445-466` | `detach()` 内 `clearTimeout(state.settle)`（经 `view.clearTimeout`）+ `state.observer.disconnect()` + 置空 | 草案补丁点 4 |
| P8 | `:619-637` | `MutationObserver` 注册：**挂在 `state.offs = offs`（`:637`）之前**，`offs.push` 在赋值前完成；`root.isConnected` 为假时早退 | **M3** / **S4** |

`M4` 勘误已在验收脚本中体现（`detach` 在 `:445`，文件 639 行；「一次 j」按实测为两次）。
`M5` 验收阈值按审计修订版执行，见第三节。

---

## 三、验收结果

### 3.1 静态与单测

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx tsc --noEmit` | exit 0 |
| 构建 | `npm run build` | 成功，`main.js` 365403 字节并同步到 `.obsidian/plugins/english-reading/` |
| 单测 | `node test/run.mjs` | **17/17 PASS，751 asserts** |
| 样式哈希 | `shasum -a 256 styles.css` | `4347c261…b8d3`，与改前一致 |

> 关键环境坑：Obsidian 对插件 main.js 走 `window.require` 模块缓存，`location.reload()` 后仍加载旧 bundle（表现：模块探针恒 MISSING、白屏不消失）。验收必须 `disablePlugin` + 删 `require.cache` 中 english-reading 条目 + `enablePlugin`。本报告全部数据均在该流程下采集。

### 3.2 A 组：`focus=on`、`progressive=off`（完整渲染，对照审计阈值）

| 用例 | 阈值 | 实测 | 判定 |
|---|---|---|---|
| 滚 1 屏（top≈672） | textLen ≥ 400、focusN=1 | textLen **1093**、focusN=1、visible=26 | PASS |
| 滚 2 屏（top≈1344） | textLen ≥ 600、focusN=1、visible ≥ 8 | textLen **1267**、focusN=1、visible=31 | PASS |
| 滚 3 屏（top≈2016） | textLen > 0、无 visible=0 帧 | textLen **1122**、visible=25 | PASS |
| 往返回顶 | marked 恢复 19、visible ≥ 15、textLen ≥ 700 | marked=19、visible=18、textLen=800 | PASS |
| 连续滚动帧采样 | badCount=0、rAF 间隔 p95 < 20ms | 214 帧、**badCount=0**、p95=**19ms** | PASS |

### 3.3 B 组：`focus=on`、`progressive=on`（渐进披露，默认使用态）

| 用例 | 阈值 | 实测 | 判定 |
|---|---|---|---|
| 滚 1 / 2 / 3 屏 | textLen > 0、focusN 恒 1 | 63 / 134 / 63，focusN 恒 1，visible=3 | PASS（渐进披露下仅显示焦点区，属设计行为） |
| 往返回顶 | textLen > 0 | 60 | PASS |
| 帧采样 | badCount=0、p95 < 20ms | 212 帧、badCount=0、p95=18ms | PASS |
| 键盘回归 | ArrowDown 后焦点不得被 settle 拉回 | before=134 → +300ms=109 → +1100ms=109（未回落）；二次 ArrowDown=162；`j`=172 | PASS |

### 3.4 C9 关闭态残留

布尔值关闭 `focus` 后：`staleTotal=0`、`staleBlock=0`、`dim=0`、`progressive=0`、`focusAttr=0` —— DOM 完全干净，PASS。

> 说明：早期用 `cdp.py` 的 `set_feature` 测试得到「残留 25–31 块」，根因是该封装把 `'false'` 以**字符串**写入（truthy），造成插件状态与 DOM 不一致的假象，非产品缺陷。改用布尔赋值后 C9 干净。已据此修正验收脚本。

### 3.5 证据文件

- `temp/evidence/D7-fix/d7-final-accept.json`（B 组 + 键盘 + C9）
- `temp/evidence/D7-fix/d7-final-A-group.json`（A 组）
- 验收脚本：`temp/d7-final2.py`、`temp/d7_accept_a.py`、`temp/c9_ui3.py`

---

## 四、Known Limitation（D7 保留项）

> **D7 known-limitation**
>
> 1. **已修复**：阅读视图（preview）滚动时，分块渲染替换 `.markdown-preview-sizer` 子节点导致 `data-rdx-block="focus"` 归零、整屏 `visibility:hidden` 的白屏与整屏文字丢失现象。本次补丁通过「重绘前清差量缓存 + MutationObserver 观察子节点变动 + 120ms debounce 补绘」消除该现象，实测三屏滚动与往返回顶无零字帧（214 帧 badCount=0）。
> 2. **未修复（已知限制）**：焦点**不会**随滚动自动推进到新视口内容。原因是 Obsidian 分段渲染会替换/回挂 section，焦点索引与 DOM 块的生命周期无法可靠对齐；当前实现退化为「无可见角色块时回退到初始索引」，因此滚动后需要用户手动推进焦点。
> 3. **建议用法**：滚动定位后使用 `j`（展开下一块）与 `ArrowUp` / `ArrowDown`（切换焦点块）键控推进，可获得稳定的渐进披露体验。
> 4. **残余降级**：极端滚动节奏下仍可能出现字符级（非整屏）可见量下降，属分段渲染固有限制，不影响可读性与数据完整性。

---

## 五、遗留与后续建议

| 编号 | 事项 | 建议 |
|---|---|---|
| R1 | 焦点不随滚动推进 | 若后续要关闭该限制，需换思路：以「内容偏移量 → 块索引」映射替代 DOM 引用，或监听 section 变更后按 scrollTop 反算焦点，需单独立项 |
| R2 | 测试工具缺陷 | `cdp.py` 的 `set_feature` 写入字符串导致状态污染，应改为布尔；`ajs()` 封装会把代码拼接两次且吞返回值，建议弃用改 `js()` |
| R3 | 观察器触发频率 | 当前 `childList` 观察器每次变动排一次 rAF 重绘，实测 p95 18–19ms 接近 20ms 阈值；长文档建议监控，必要时加 16ms 合并标记 |
| R4 | `SETTLE_MS=120` | 为本次实测值，不同机器/文档规模可能需要校准，已在代码中标注为 const |

---

## 六、结论

在「消除白屏与文字丢失、保留 known-limitation」的目标下，本补丁达成目标并通过全量验收：静态检查、构建、单测 17/17（751 asserts）、A/B 两组真机滚动与帧采样、键盘回归、C9 关闭态清理全部通过，`styles.css` 零改动。焦点不随滚动自动推进作为已知限制保留，并已在第四节明确记录用法建议。
*（内容由AI生成，仅供参考）*
