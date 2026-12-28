---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_3006a23f020e11f2b7a2525400f8a581
    ReservedCode1: IWfeBpGga2br9gUWPSkLhqo0C+WX+PW5mnmEvZw56lSnAOcmlNJhnWvaECMK2ux8nxygqyvXNacHYcYDfFPrb+MGv3jb+L2Yxf9nXz3Ej8b2eJxmxwb3JyotuwHLrwfaz5hEegPdfjbP9Mq80pCBaIz0ydcwAdhxQHrg0tGEU91cybh50RVlvaCt2lc=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_3006a23f020e11f2b7a2525400f8a581
    ReservedCode2: IWfeBpGga2br9gUWPSkLhqo0C+WX+PW5mnmEvZw56lSnAOcmlNJhnWvaECMK2ux8nxygqyvXNacHYcYDfFPrb+MGv3jb+L2Yxf9nXz3Ej8b2eJxmxwb3JyotuwHLrwfaz5hEegPdfjbP9Mq80pCBaIz0ydcwAdhxQHrg0tGEU91cybh50RVlvaCt2lc=
---

# S4 阶段结果报告（D4：设置页锁定集合与守卫）

- 阶段：S4
- 缺陷：D4（设置页开关未按互斥规则整体置灰、锁定后仍可点击、切 mode 后面板不刷新）
- 完成时间：2026-12-27 23:58
- 结论：**已完成并通过整机验收（13/13 PASS）**

## 1. 改动范围

唯一改动文件：`src/settings.ts`（备份 `temp/backup/settings.ts.pre-S4.bak`，sha256 `303abda7...`）

| # | 位置 | 改动 |
| --- | --- | --- |
| ① | 顶部 import | 引入 `lockedKeys`（来自 `./lib/mutex`） |
| ② | 功能开关区（约 154–190 行） | 先 `lockedKeys(s.features, s.bionic.mode)` 预算 `lockedKeySet` / `lockedReasonMap`，逐项用 `lockedKeySet.has(row.key)` 决定 `setDisabled`，并在描述追加 `不可用：{原因}` |
| ③ | 各 `tg.onChange` | 命中锁定集合即 `setValue` 回填并 `return`，不写 settings |
| ④ | `onBionicChange`（508 行） | `commit(false)` → `commit(patch.mode !== undefined)`，切 mode 时立即重绘面板 |

未触碰：`src/lib/mutex.ts` 的互斥规则表与 `PRESET_FEATURES`、`styles.css`、`manifest.json`。

## 2. 门禁

| 层 | 命令 | 结果 |
| --- | --- | --- |
| T0 静态 | `npx tsc --noEmit` | 通过 |
| T0 构建 | `npm run build` | 成功 78ms，产物直写 `.obsidian/plugins/english-reading/main.js`（shasum `d488dc04d4761e30dc3a258f0f769367d5fa5587`） |
| T1 离线 | `node test/run.mjs` | 17 用例 / 751 断言 / 0 FAIL / 25.5s |

S4 未新增纯函数，锁定计算复用 `mutex.ts` 的 `lockedKeys`（已有 `mutex-test`、`f1-settings-test` 覆盖），故 T1 无新增用例。

## 3. 真机验收（整窗重载后）

证据：`temp/evidence/S4/s4-acceptance-after-reload.json`

| 场景 | 检查点 | 结果 |
| --- | --- | --- |
| A 基线（bionic=on, mode=weight） | F1/F5 均未置灰、无「不可用」文案 | PASS |
| C 页内切 mode→color | F1 立即置灰 + 原因文案；面板即时重绘（display 调用 ≥1） | PASS |
| W 切回 mode=weight | F1 解除置灰，且 `features.pos` 未被自动开启 | PASS |
| B beeline=on | F1、F5 同时置灰并各带原因 | PASS |
| 守卫 | 手工移除 `is-disabled` 后点击已锁定 F5，`features.bionic` 保持 true 不变（UI 回填） | PASS |
| E 还原 | 全部恢复默认（bionic=on / pos=off / beeline=off / mode=weight） | PASS |

合计 13 项断言全部 PASS。

## 4. 关键排障：假重载

首次验收出现异常现象：切换 mode 后 `settings.bionic.mode` 变为 color，`saveSettings` 与 `refresh` 计数均增长，但 `display()` 调用次数为 0，F1 不置灰。

定位过程：
1. 实例级包装 `display` 计数 → 打开设置页计数 +2 正常，切换后 0；
2. 直接 `await tab.commit(true)` → 计数 +1，说明 `commit` 重绘链路正常；
3. 读构建产物：`commit(t.mode!==void 0)` 确为新代码；
4. 给插件实例打 expando 标记后调用 `app.plugins.disablePlugin` → `plugins[id].enabled` 仍为 `true`，标记残留，原型包装残留。

结论：**`disablePlugin` + `enablePlugin` 在本环境并未重建插件实例与代码**，`reload_plugin()` 属假重载，运行的一直是 S4 改动前的 `main.js`。整窗重载 `location.reload()` 后同一套脚本 13/13 全 PASS。

## 5. 环境结论更新

1. 改 `styles.css` 后需整窗重载（D7 阶段已记录）。
2. **改 `src/` 后的真机验收同样需要整窗重载**：`disablePlugin → enablePlugin` 不重载插件代码，也不重注入 styles.css；`PLAN_STATE.json` 的 `environment_findings` 已补记。

## 6. 遗留与下一步

- D7 打印路径仍缺人工 `Ctrl+P` 目视确认（CSS 级联等价已验证）。
- D6（F4 关闭后 `--rdx-focus-dim-alpha` / `--rdx-contrast-boost` 内联残留，低危、无视觉影响）未处理，可作 S5 收口项。
- `src/settings.ts` 改动与 `PLAN_STATE.json` 尚未提交 git，如需入库可提交为 `fix(S4): 设置页锁定集合与守卫`。
*（内容由AI生成，仅供参考）*
