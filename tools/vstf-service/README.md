---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_a78abbae01a911f2b7a2525400f8a581
    ReservedCode1: 0B2oyf7VFK7CR6ia6VrsmKHdI95dC/EIH9oqGkUDun05v+lOF3/4W0i6hoM1lFygBckE3w4Bu3eJQMaFsotNuBOPeHPuDYmoauuHt7wQhDNoSzuD0OXEdmq9507hT7dvt7F1RdElqbAk/l/EBxWPLier0ZKKsQ3voyk35EpUfs3KRNi0x763JQVjuTE=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_a78abbae01a911f2b7a2525400f8a581
    ReservedCode2: 0B2oyf7VFK7CR6ia6VrsmKHdI95dC/EIH9oqGkUDun05v+lOF3/4W0i6hoM1lFygBckE3w4Bu3eJQMaFsotNuBOPeHPuDYmoauuHt7wQhDNoSzuD0OXEdmq9507hT7dvt7F1RdElqbAk/l/EBxWPLier0ZKKsQ3voyk35EpUfs3KRNi0x763JQVjuTE=
---

# VSTF 句法服务

给 `english_reading` 插件的 F3（意群视觉阶梯）提供基于 spaCy 依存分析的**语法边界候选点**。

## 职责边界

| 归服务端 | 归插件侧 `src/lib/vstf.ts` |
|---|---|
| 依存分析、枚举语法边界候选、给出候选点的嵌套层级 | 词数窗口过滤、两阶段吸附、相邻断点合并、整句兜底、最终层级推导 |

服务端**不做**断行决策。这样规则引擎（`RuleBreakProvider`）与句法引擎（`HttpBreakProvider`）共用同一套吸附逻辑，换引擎不改变版式口径。

## 环境

已创建 conda 环境 `vstf-service`（Python 3.12），装好 `spacy==3.8.21` + `en_core_web_sm` + `fastapi` + `uvicorn`。

重建方式：

```bash
$HOME/miniconda3/bin/conda create -n vstf-service python=3.12 -y
$HOME/miniconda3/envs/vstf-service/bin/pip install -r requirements.txt
$HOME/miniconda3/envs/vstf-service/bin/python -m spacy download en_core_web_sm
```

## 启动 / 停止

```bash
./start.sh                    # 前台运行，Ctrl-C 停止
nohup ./start.sh > svc.log 2>&1 &   # 后台运行

# 停止（按端口找进程）
lsof -nP -iTCP:8765 -sTCP:LISTEN | awk 'NR>1{print $2}' | xargs -r kill
```

可用环境变量覆盖：`VSTF_PYTHON`、`VSTF_PORT`（默认 8765）、`VSTF_SPACY_MODEL`。

## API

### `GET /health`

```json
{"status":"ok","service":"vstf-syntax","model":"en_core_web_sm","spacy_version":"3.8.21","maxLevel":3}
```

插件每 30s（TTL）探活一次；探活失败则降级到规则引擎，状态栏显示「引擎：规则」。

### `POST /candidates`

请求：

```json
{"text": "He left the company after the audit that the regulator had ordered in March exposed serious gaps in the reporting of losses."}
```

响应：

```json
{
  "candidates": [
    {"offset": 20, "level": 1, "dep": "mark",   "token": "after"},
    {"offset": 36, "level": 2, "dep": "relcl",  "token": "that"},
    {"offset": 67, "level": 3, "dep": "prep",   "token": "in"},
    {"offset": 97, "level": 2, "dep": "prep",   "token": "in"},
    {"offset": 114,"level": 3, "dep": "prep",   "token": "of"}
  ],
  "sentenceCount": 1
}
```

- `offset`：相对 `text` 的**字符偏移**，指向块起首位置（通常是 that/which/after/in 等引导词）
- `level`：该块的嵌套深度，0–3，封顶 3
- `dep`：spaCy 依存关系名，用于调试与断言

## 层级算法

沿 token 到 ROOT 的依存路径累计「缩进型」边：

- **计入**：`advcl` 状语从句、`acl`/`relcl` 定语从句、`prep` 介词短语、`xcomp`、`ccomp`、`csubj`
- **从句类边在路径上连续出现时合并为同一层**：避免 `mark(after) -> advcl(exposed)`、`relcl(that) -> acl(ordered)` 被重复计数
- **`prep` 不合并**：嵌套 PP 是真实层级（`in the reporting of losses` → in=2, of=3）
- **并列（`cc`/`conj`）不增层**
- 封顶 `MAX_LEVEL=3`，与插件侧 `VSTF_MAX_LEVEL` 一致

`MAX_LEVEL=3` 有实证依据：依存树库统计显示真实语言的中心递归不超过 3 层；三层及以上结构 MDD（平均依存距离）已超过 4，接近人类句法复杂度上限。

## 已知限制

1. 无缓存：同一文本重复请求会重复分析（插件侧有 512 条规划缓存兜底）
2. 首屏延迟 = 一次批量候选请求；服务停止时约等于一次探活超时（1200ms）
3. 无 /break 端点（切块规划已完全落在插件侧，服务只提供 /health 与 /candidates）
4. 句子边界用 spaCy `doc.sents`，缩写、引文可能在边界处误判
5. 引擎恢复由插件的渲染事件驱动（规则分支 60s 重探一次、失败态探活 5s 限频），**不加定时器自恢复**：用户长时间静止、不触发任何渲染时，服务恢复后引擎要到下一次渲染才会切回服务模式
*（内容由AI生成，仅供参考）*
