---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_65c4d0e403ef11f2b7a2525400f8a581
    ReservedCode1: TzitepR72q0YSfaZ4azd2BrQUT6c5ctdhOwTBMh84QlJMBfbwKbvXxsM8huUMGvLQRsMl8/m5jcPVFFMVYYhPINWI/S9aQRjKOhgbY+Kansdl0GF5iHKE9WN9LqIzcToaoXmYdPe38+vnv/yRq/6WLs3ugKzCfDANxMxRbcNhp9uHgp1dNnsYzbO5iE=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_65c4d0e403ef11f2b7a2525400f8a581
    ReservedCode2: TzitepR72q0YSfaZ4azd2BrQUT6c5ctdhOwTBMh84QlJMBfbwKbvXxsM8huUMGvLQRsMl8/m5jcPVFFMVYYhPINWI/S9aQRjKOhgbY+Kansdl0GF5iHKE9WN9LqIzcToaoXmYdPe38+vnv/yRq/6WLs3ugKzCfDANxMxRbcNhp9uHgp1dNnsYzbO5iE=
---

# S10：启动即「引擎：规则」且无法手动切换 —— 定位与修复

日期：2026-12-30
现象：启动 Obsidian 打开 `测试.md`，F3 开启但状态栏显示「引擎：规则」，等待不变，界面无任何引擎切换入口。

## 一、定位结论（两条叠加）

### 1. 直接原因：spaCy 服务没有运行

- 实测 `curl http://127.0.0.1:8765/health` → curl exit 7（连接被拒）；`lsof -iTCP:8765 -sTCP:LISTEN` 无监听；无任何 `uvicorn` 进程。
- 引擎判定链路（`src/main.ts`）：`onload() → detectChunkEngine() → provider.probe() → GET 127.0.0.1:8765/health`，探活失败即 `setChunkEngine('rule')`。服务不在 = 必然规则引擎，与配置无关（`data.json` 里的 `chunk.engine` 不参与运行态判定）。
- 服务为何没起：服务是前台脚本 `tools/vstf-service/start.sh` 手动拉起的，没有开机自启。系统当日升级到 macOS 27.3.1 后重启，服务随之消失。

### 2. 体验原因：插件没有任何手动切换引擎的入口

- 引擎是纯自动探测，命令面板原有 8 个命令中无引擎相关项；状态栏点击是「全部效果总开关」，F3 按钮是「本篇会话开关」。
- 唯一自动恢复通道是 `reprobeEngineOnActivate()`，挂在 `window.focus` / `document.visibilitychange` 上（5s 节流，`probe(true)` 绕 TTL）。服务没起时，无论怎么聚焦重探都返回失败，因此表现为「等半天还是规则模式」。

## 二、修复

### 1. 服务开机自启（已按确认执行）

新增 `~/Library/LaunchAgents/com.diessen.vstf-syntax-service.plist`：

- `ProgramArguments` = `/bin/bash …/english_reading/tools/vstf-service/start.sh`
- `RunAtLoad` + `KeepAlive` + `ThrottleInterval=10`
- 日志：`/tmp/vstf-service.launchd.log`
- 卸载方式：`launchctl bootout gui/$UID/com.diessen.vstf-syntax-service && rm ~/Library/LaunchAgents/com.diessen.vstf-syntax-service.plist`

实测：`launchctl print` 显示 `state = running`；手动 `pkill uvicorn` 后 14 秒内被自动拉起（PID 3750 → 3810），`/health` 正常。

### 2. 插件新增手动切换命令

- `src/main.ts` 新增命令 `rescan-chunk-engine`「重新探测意群引擎（切换到服务模式）」。
- 新增方法 `rescanChunkEngineManually()`：绕过 5s 节流与 30s TTL，就绪则切到服务引擎并立即重排；失败则保持规则引擎并 Notice 明确原因（服务地址 + 启动命令 + 如何重试）。
- 同步测试断言：`test/cases/f3-integration.mjs`、`test/cases/integration-smoke.mjs` 命令数 8 → 9。

## 三、验证（全部走 CDP + 命令，无 GUI 操作）

| 场景 | 实测 |
| --- | --- |
| 服务运行中冷启动 Obsidian | 状态栏「阅读增强: custom（F5+F4）｜引擎：服务」 |
| 停掉服务后执行命令 | 「引擎：规则」+ Notice「未探测到本地意群服务（127.0.0.1:8765）…」 |
| 重启服务后再次执行命令 | 「引擎：服务」+ Notice「已切换到意群服务引擎（spaCy）」 |
| F3 开启后渲染 | `.rdx-vstf-line` 156 行，缩进 L0–L3 正常，v0.4 断行生效（`attend…` 主干独立行、`Prince of Abyssinia.` 完整） |

门禁：`gate.sh full` 17 用例 / 763 断言 / 0 FAIL（日志 `temp/gate/full-20261230-091819.log`）。
部署：`main.js` 371744 字节，sha256 `6b43e0a25c466b369e0d0a41ad3cc35dd0733e17ce02917a967723b7d09e17ba`。

## 四、使用与注意事项

- 引擎仍是自动判定：服务活着 → 服务；服务挂了 → 下一次渲染/聚焦自动降级规则，`/health` 探活限频 5s。
- 需要强制切换时：`Cmd+P` → 「重新探测意群引擎（切换到服务模式）」。
- **F3 是会话级开关，不落盘**：重启 Obsidian 后需要在笔记上再开一次（状态栏 F3 按钮，或命令「切换意群阶梯缩进」），否则只是不显示意群，与引擎无关。
- 服务状态自查：`curl -s 127.0.0.1:8765/health`；日志 `tail -f /tmp/vstf-service.launchd.log`。
*（内容由AI生成，仅供参考）*
