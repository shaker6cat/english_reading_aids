---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_cee20061020a11f29b6352540072b1e8
    ReservedCode1: xN/nrmYTQxSBHAno+fjetD9eMIg+/x1T0Oo7x/ogymH5PphvJ5wfCkkVIMr/vB3bM9meBucArsFXKBV5ag76zVXSjkytdarKpFjlY9m8eEIZBUoWN6tRnoNeGmmAzQvgaKRqO85MuKdIru5nhEk/Rzhf5RLa5FnS84rHCHFDEiKTqRDZXdje2IXF1aQ=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_cee20061020a11f29b6352540072b1e8
    ReservedCode2: xN/nrmYTQxSBHAno+fjetD9eMIg+/x1T0Oo7x/ogymH5PphvJ5wfCkkVIMr/vB3bM9meBucArsFXKBV5ag76zVXSjkytdarKpFjlY9m8eEIZBUoWN6tRnoNeGmmAzQvgaKRqO85MuKdIru5nhEk/Rzhf5RLa5FnS84rHCHFDEiKTqRDZXdje2IXF1aQ=
---

# D7 处理结论：B 探针 → A′ 修复 → 真机验收

日期：2026-12-27　项目：english_reading　执行路径：用户授权「走 B，按 B 结果再走 A 或 C」

---

## 一、B 方案（只读探针）结论

| 探针 | 结论 |
|---|---|
| B1（F4 未启用） | `marked=0`，J 键 / 滚轮均不改变状态，作为对照基线成立 |
| B2（F4+progressive） | progressive=on 时 `none=41`、`maxTop=1310`、`scrollH 3537→1952`，塌陷可复现 |
| B3（无 hover 按 J） | peek 集合 `[2,3]→[2,3,4]→[2,3,4,5]` 逐次扩展 —— **J 键不失效** |
| B4b（真实 hover 后按 J） | hover=1 时 peek `[2,3]→…→[2,3,4,5,6,7,8]`，`kd 4→6` —— 再次确认 J 键正常 |
| B5/D1–D3（改后首轮验收 + 诊断） | 发现**新规则未生效**，根因：`disablePlugin→enablePlugin` 不重注入 `styles.css` |

**关键纠正**：D7 原登记归因「J 键失效」不成立。真实失效链是——hover 丢失后 `onScroll` 主动跳过刷新，`resolveInitialIndex` 又因 `display:none` 使 `rect.height=0` 跳过候选，于是 `data-rdx-focus` 冻结。J 键路径本身完好。

**B 结论：塌陷与 `display:none` 直接相关，A′ 方向成立 → 走 A。**

---

## 二、A′ 落地内容（`styles.css`，共 4 处）

| 位置 | 改动 |
|---|---|
| 204–207 | 注释同步为 `visibility` 语义（保留占位、不可聚焦、无障碍优于 `opacity:0`） |
| 216 | `display: none;` → `visibility: hidden;` + `pointer-events: none;`（选择器 211–212 未动） |
| 247 | `@media print` 的 `[data-rdx-dim]` 分支补 `visibility: visible !important;` |
| 253 | `@media print` 的 `[data-rdx-progressive]` 分支补 `visibility: visible !important;` |

备份：`temp/backup/styles.css.pre-A-prime.bak`

---

## 三、环境阻塞的解决

`disable→enable` 后页面 CSSOM 中 `data-rdx-progressive` 规则数 = 0（D1 报 `matchCount=16` 但 computed 全 `display:block`，D3 报 `PROG HITS: 0`）。
改用**整窗重载**（`location.reload()`）后，规则数恢复为 2，文本已含 `visibility: hidden; pointer-events: none;`（D4 证据）。
→ 记为环境约束：**改插件 CSS 后必须整窗重载，`reloadPlugin` 不够。**

---

## 四、A′ 真机验收（整窗重载后，B6）

| 场景 | kids | none | visHid | vis | sizerH | top | scrollH | maxTop |
|---|---|---|---|---|---|---|---|---|
| progressive=off | 18 | 0 | 0 | 17 | 3472 | 0 | 3536 | 2789 |
| progressive=on | 18 | **0** | **15** | 3 | **3472** | 0 | **3536** | **2789** |
| on + hover(3) | 18 | 0 | 15 | 2 | 3472 | 0 | 3536 | 2789 |
| on + J×1 | 18 | 0 | 14 | 3 | 3472 | — | 3536 | 2789 |
| on + J×2 | 18 | 0 | 13 | 4 | 3472 | — | 3536 | 2789 |
| on + J×3 | 18 | 0 | 12 | 5 | 3472 | — | 3536 | 2789 |
| 滚到底 ×1 | — | 0 | — | — | — | 2789 | — | — |
| 滚到底 ×2 | 18 | 0 | — | — | 3847 | **3164** | **3911** | **3164** |
| 关 progressive | 18 | 0 | 0 | 15 | 3847 | 3164 | 3911 | **3164** |

**判定**
1. 塌陷消除：progressive on/off 的 `sizerH / scrollH / maxTop` **逐项相等**（3472 / 3536 / 2789），改前为 1952 vs 3537。
2. 可达范围恢复：滚到底 `scrollTop=3164`，与关闭态一致。
3. 渐隐语义保留：`visHid=15`，隐藏块仍不可见；J 键逐次扩展 peek 且 `visHid` 递减 15→14→13→12，reveal 逻辑未回归。
4. 无副作用：关闭 progressive 后 `visHid=0`、关闭 focus 后 `marked=0`，设置已还原默认。

---

## 五、打印路径

| 手段 | 结果 |
|---|---|
| CSSOM 检查 | `@media print` 两条规则均已解析，含 `visibility: visible !important`（D5） |
| 选择器匹配 | `matchPrintSel=True` |
| 级联等价（同选择器 + 同声明注入 screen） | 隐藏块 `15→0`，可见块 `2→17`；移除后回退（B8） |
| `Emulation.setEmulatedMedia('print')` | 无效，`matchMedia('print')` 恒 False |
| `Page.printToPDF` | 本 Electron 无此域方法（-32601） |
| `workspace:export-pdf` | 命令返回 true，磁盘无产出 |

**结论**：打印兜底在 CSS 层成立且规则已被解析，但缺端到端实证。**遗留动作：人工按一次 Ctrl+P 目视确认不丢内容。**

---

## 六、门禁（终态）

- `npx tsc --noEmit` 通过
- `npm run build` 成功（65ms），`styles.css` 已同步至 `.obsidian/plugins/english-reading`，两处 shasum 一致（`e6133b7e…`）
- `node test/run.mjs`：17 用例 / PASS 17 / FAIL 0 / 751 断言 / 26.3s

---

## 七、D7 最终口径

D7 状态：`resolved_degraded_to_known_limitation`。

- **不得**表述为「D7 已彻底解决」。
- 正确表述：progressive=on 的页面塌陷与滚动不可达已消除；残余为**观感限制**——隐藏块保留占位，滚动条长度反映全文而非当前可见内容。
- 后续：S4（`settings.ts` 锁定集合与 `lockedKeys`）可推进；打印需一次人工目视确认。

## 八、证据清单

`temp/evidence/B1/`：`b6-after-fix.json`、`b7-print.json`、`b8-print.json`、`d4-window-reload.json`、`d5-print-diag.json`、`b3-probe.json`、`b4b-probe.json`、`b5-after-fix.json`、`d1-css-diag.json`、`d2-style-mount.json`、`d3-style-content.json`
*（内容由AI生成，仅供参考）*
