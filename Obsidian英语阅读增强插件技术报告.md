---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: a35bb41cb37cf0a3d112108e63866682_5c80d69f00dd11f2b7a2525400f8a581
    ReservedCode1: RQptJCWd6NjUP+sjbLot/AMnuQbvAqH4EWJGryA0ls8QwdhlKgBS2zshhEeDhtbmBKfiIB6LhZDvLSI3axCgAabEJ6t3WiQjYIl4MTbtPaDs3VOFFpFBqbvnXgKkZvSyuPPqKTOBRXgOAO4DvL25atuC9S2busnQTz+5F2I7YHd7HaTUV4bjRD0SA+8=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: a35bb41cb37cf0a3d112108e63866682_5c80d69f00dd11f2b7a2525400f8a581
    ReservedCode2: RQptJCWd6NjUP+sjbLot/AMnuQbvAqH4EWJGryA0ls8QwdhlKgBS2zshhEeDhtbmBKfiIB6LhZDvLSI3axCgAabEJ6t3WiQjYIl4MTbtPaDs3VOFFpFBqbvnXgKkZvSyuPPqKTOBRXgOAO4DvL25atuC9S2busnQTz+5F2I7YHd7HaTUV4bjRD0SA+8=
---



# SPEC: Obsidian 英语阅读增强插件 — AI 执行规格

```yaml
schema: ai-exec-spec/v1
purpose: 约束并指导 AI 开发本插件；本文是权威约束源，非人类阅读文档
audience: AI coding agent
scope: 单人自用 / macOS only / Obsidian 插件形态
status: authoritative
revision: v3 (v2 = 规格重写；v3 = 增补 §1.4 工程路径约定)
doc_path: /Users/diessen/Documents/fire_service_certification_exam/english_reading/Obsidian英语阅读增强插件技术报告.md
dev_root: /Users/diessen/Documents/fire_service_certification_exam/english_reading
plugin_dir: /Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins
plugin_install_dir: /Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading
```

---

## §0 元规则（AI 必须首先遵守）

| ID | 规则 | 级别 |
|---|---|---|
| R0.1 | 本文条目是约束不是建议。`MUST` > `SHOULD` > `MAY` | MUST |
| R0.2 | 动手写代码前必须完整读取 §2，任何违反 §2 的实现直接驳回，不得以"体验更好"为由例外 | MUST |
| R0.3 | 不得扩展 §1.2 所列范围外功能 | MUST NOT |
| R0.4 | 外部文章/他人观点与本文冲突时，以本文为准（本文已吸收并修正其错误前提，见 §2.9） | MUST |
| R0.5 | 每完成一个功能，必须跑通 §9 对应断言才可进入下一阶段 | MUST |
| R0.6 | 本文存在"未决项"（§12）时，按 §12 默认值实施，不得臆造替代方案 | MUST |

---

## §1 目标与范围

### §1.1 IN-SCOPE（必须实现）

| ID | 功能 | 唯一职责 |
|---|---|---|
| F1 | 词性/语法高亮 | token 级颜色标注 |
| F2 | Beeline 渐进色彩 | 按视觉行位置的色彩引导 |
| F3 | 意群断句 | 在短语边界插入换行 |
| F4 | 专注遮罩 + 渐进披露 | 块级可见性控制 |
| F5 | 仿生阅读 Bionic | 词前缀加粗/加深 |
| — | 预设编排层 | 3 套预设 + 单项模式 |
| — | 设置页 + 命令 + 状态栏 | 开关与参数 |

### §1.2 OUT-OF-SCOPE（MUST NOT 实现）

独立桌面软件 / EPUB·PDF 解析 / 文件管理与阅读器 UI / 云端或大模型 API 调用 / 账号与同步 / 富文本导出 / 移动端专项适配（P5 之后再评估）/ 翻译 / 词典弹窗 / 朗读。

### §1.3 使用形态定义（决定 RenderPlan 输入）

| 用例 | 定义 | 实现差异 |
|---|---|---|
| USECASE-A 混合 | 同时启用 ≥2 项，受 §6 判定表约束 | RenderPlan 输入为集合，走冲突裁决 |
| USECASE-B 单项 | 仅启用 1 项 | RenderPlan 输入为单元素，跳过冲突裁决（fast path） |

USECASE-B **不是**独立插件，见 §7.1。

### §1.4 工程路径（MUST 严格遵守，不得擅自更改）

| 项 | 绝对路径 | 性质 |
|---|---|---|
| 开发项目根目录（`dev_root`） | `/Users/diessen/Documents/fire_service_certification_exam/english_reading` | 源码、构建脚本、本文档所在位置；唯一开发位置 |
| 插件目录（`plugin_dir`） | `/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins` | Obsidian 运行时加载插件的目录 |
| 插件安装子目录（`plugin_install_dir`） | `/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading` | 构建产物落点，Obsidian 从此处加载 |
| 本文档权威路径（`doc_path`） | `/Users/diessen/Documents/fire_service_certification_exam/english_reading/Obsidian英语阅读增强插件技术报告.md` | 若存在其他副本，一律以本路径为准 |

| ID | 路径规则 | 级别 |
|---|---|---|
| P1 | 源码 MUST 位于 `dev_root`；MUST NOT 在 `plugin_dir` 内直接开发或改源码 | MUST |
| P2 | 构建产物 ONLY 三个文件：`main.js`、`manifest.json`、`styles.css`，MUST 落在 `plugin_install_dir` | MUST |
| P3 | `manifest.json` 的 `id` MUST 为 `english-reading`，与安装子目录名一致；`name` MAY 为「English Reading Aids」 | MUST |
| P4 | `manifest.json` MUST 设 `isDesktopOnly: true`（本项目仅 macOS 桌面端） | MUST |
| P5 | 产物同步 MUST 由构建脚本（esbuild → 直接输出到 `plugin_install_dir`）或软链完成；MUST NOT 依赖手工复制 | MUST |
| P6 | MUST NOT 读写或修改 `plugin_dir` 下的其他插件（`floating-toc` / `image-captions` / `obsidian-excalidraw-plugin` / `obsidian-hover-editor` / `obsidian-link-converter`） | MUST NOT |
| P7 | 本插件仅服务该 vault（消防考试库）本地自用；MUST NOT 添加社区市场发布配置（`versions.json` 发布流、GitHub Release 工作流） | MUST NOT |
| P8 | 调试产物、日志、临时文件 MUST 写入 `dev_root/temp`，MUST NOT 污染 vault 正文目录 | MUST |
| P9 | `main.js` 由 esbuild 产出；`external` 列表按 §2 C4 配置，`obsidian` 与 `@codemirror/*`、`@lezer/*` 一律 external | MUST |
| P10 | 每次改动后重载方式：Obsidian 内关闭再启用插件，或使用热重载；MUST NOT 要求用户重装插件 | SHOULD |

```text
english_reading/                     # dev_root
├── src/                             # TS 源码
├── temp/                            # 调试产物、日志（P8）
├── esbuild.config.mjs               # outfile 指向 plugin_install_dir/main.js
├── manifest.json                    # id = english-reading
├── styles.css
├── package.json
├── tsconfig.json
└── Obsidian英语阅读增强插件技术报告.md   # 本文档

.obsidian/plugins/english-reading/   # plugin_install_dir
├── main.js
├── manifest.json
└── styles.css
```

---

## §2 平台约束（硬约束，违反即驳回）

| ID | 约束 | 后果 |
|---|---|---|
| C1 | 双渲染通道：Reading View 用 `registerMarkdownPostProcessor`；Live Preview/Source 用 CM6 extension。二者互不替代 | 只写一套 = 某个视图功能静默失效 |
| C2 | 编辑器内行内效果只能用 `Decoration.mark({class})`；块级用 `Decoration.line`；**MUST NOT 手动插入/包裹 DOM 节点** | CM6 重绘会抹掉并破坏光标与撤销栈 |
| C3 | 编辑器内 **MUST NOT** 用 `Decoration.widget` 插入 `<br>` 实现 F3 | 视觉行与逻辑行脱钩，↑/↓ 落点错乱 |
| C4 | esbuild `external` 必须含 `obsidian` 与全部 `@codemirror/*`、`@lezer/*`；**MUST NOT** 打包自带副本 | 双 CM6 实例导致装饰失效或崩溃 |
| C5 | 只缓存文档 offset；**MUST NOT** 缓存屏幕坐标或 rect（光标行展开会改变布局） | 装饰错位 |
| C6 | 所有样式 MUST 走 CSS 变量（`--rdx-*`），且选择器作用域限定在 `[data-rdx="on"]` 容器内；**MUST NOT** 覆盖 Obsidian 全局变量或写 `!important` 于 `.markdown-*` 全局类 | 主题、其他插件冲突 |
| C7 | 排除区（**MUST NOT** 标注/断行/遮罩）：`code`、`pre`、`frontmatter`、行内 URL、`table`、HTML 块、`mjx-container`（LaTeX）、callout 标题行、`internal-embed` | 破坏渲染与语义 |
| C8 | 段落文本送入分词器前，MUST 先剥离 Markdown 语法字符并建立 offset 映射；映射失败的 token MUST 丢弃，不得插值修正 | 高亮整体错位 |
| C9 | 所有效果 MUST 可一键关闭且关闭后 DOM 完全还原（无残留 span/class/<br>） | 脏 DOM 累积 |
| C10 | `@media print` 内 MUST 关闭 F4 与 F2 | 打印黑块/淡字 |

### §2.9 已核实的错误前提（AI MUST NOT 采信）

| 错误说法 | 事实 | 影响 |
|---|---|---|
| "Obsidian 是 Electron，可自由操作 DOM/CSS，5 个效果毫无阻力" | 仅 Reading View 成立；Live Preview 的 DOM 归 CM6 所有 | 照此实现会在编辑视图崩坏 |
| "CM6 装饰器可轻松实现全部 5 项" | F5/F1 轻松；F2 依赖 rect 而编辑器虚拟滚动会销毁视口外 DOM；F3 受 C3 禁止 | 编辑器侧仅 F5/F1 落地（P4 可选） |
| "Beeline 用 `background-clip:text` + 线性渐变" | 该方案依赖 `-webkit-text-fill-color:transparent`，会覆盖子元素 `color`，与 F1 硬冲突且 CJK 渲染有坑 | F2 实现方式改为 §5.2，MUST NOT 用 background-clip |
| "几百行 TS 跑通原型" | 单项成立；混合的成本在样式互斥治理 | 阶段划分按 §8 执行，不按"功能数量"估算 |

---

## §3 数据契约（IR，双适配器共用）

MUST 先产出统一 IR 再渲染，MUST NOT 让两个适配器各自解析文本。

```ts
type Span = { from: number; to: number; cls: string[] };   // 文档 offset 区间
type Pos = 'noun'|'verb'|'adj'|'adv'|'prep'|'conj'|'pron'|'det'|'other';

interface Token { from: number; to: number; text: string; pos: Pos; sentenceId: number }
interface Sentence { id: number; from: number; to: number; tokenIds: number[] }
interface Chunk { from: number; to: number; kind: 'np'|'vp'|'pp'|'clause'; tokenIds: number[] }
interface BlockAnalysis { hash: string; tokens: Token[]; sentences: Sentence[]; chunks: Chunk[] }

interface RenderPlan {
  inline: Span[];          // 已完成通道裁决与区间合并
  breaks: number[];        // 文档 offset，仅 Reading View 消费
  focusBlocks: string[];   // 焦点块选择器结果
  dim: boolean;
}
```

规则：

- `BlockAnalysis` 以 `hash(纯文本)` 为键缓存，LRU 容量 200 块，命中率 < 60% 视为缓存失效需排查。
- `Span.cls` MUST 为纯 class 名（无内联 style），F2 例外见 §5.2。
- `RenderPlan.inline` 输出前 MUST 做区间合并（§6.4），保证任意两 span 不重叠且按 `from` 升序。

---

## §4 渲染管线（顺序不可变）

```text
STAGE 0  extract   : 取块级文本，按 C7 过滤排除区，剥离语法字符 → plainText + offsetMap
STAGE 1  analyze   : plainText → BlockAnalysis（分词/POS/sentence/chunk），写缓存
STAGE 2  decorate-w: F5 先于一切（改变字宽 → 影响后续断点）
STAGE 3  layout    : F3 断行（依赖 STAGE 2 的最终字宽）
STAGE 4  color     : F2 与 F1（同占 color 通道 → 按 §6.2 只允许一个）；F2 必须在 STAGE 3
                     之后基于最终视觉行做测量
STAGE 5  visibility: F4 遮罩（最后，因为前面各步都在改变 DOM 结构/高度）
```

| 顺序锁 | 理由 | 违反后果 |
|---|---|---|
| F5 必须在 F3 前 | 加粗改变字宽，先断行会导致断点漂移 | 意群断点与实际行宽不符，出现半截行 |
| F2 必须在 F3 后 | F2 依据视觉行分组计算颜色，断行会重排视觉行 | 渐变与视觉行错配 |
| F4 必须最后 | 焦点块依赖最终块高度与数量 | 焦点偏移、遮罩错位 |
| F1 位置 | 纯颜色，不改变布局，可在 STAGE 4 任意时刻 | 无 |

每个 STAGE 完成后 MUST 等待一次 `requestAnimationFrame` 再做下一 STAGE（Reading View 侧），MUST NOT 在同一帧内连续改写布局后立即测量。

---

## §5 功能规格

### §5.1 F1 词性 / 语法高亮

| 项 | 规范 |
|---|---|
| 引擎 | `compromise`（MUST）。MUST NOT 引入 transformers.js / ONNX / 远程服务 |
| 分词 | 用 compromise 自带 tokenizer；`Provided`：输出需自行做 offset 对齐 |
| 输出范围 | ONLY 内容词 `{noun, verb, adj, adv}`。虚词（prep/conj/pron/det）**MUST NOT 着色**（SHOULD 可选加淡下划线，默认关闭） |
| 句首降权 | 段落首词、句首大写词若被判为 `noun`，SHOULD 降级为 `other`（避免专名误标） |
| class | `rdx-pos-noun` / `rdx-pos-verb` / `rdx-pos-adj` / `rdx-pos-adv` |
| 通道 | Reading: 包裹 `<span>`；Editor: `Decoration.mark`（P4 可选） |
| 降级 | 段长 > 800 词时整段跳过（性能） |
| 已知坑 | 连字符词（`well-known`）、缩写（`don't`、`U.S.`）需保证不切断；标记符号必须已在 STAGE 0 剥离 |

### §5.2 F2 Beeline 渐进色彩

| 项 | 规范 |
|---|---|
| 实现 | **词级 `color`（连续插值）**。MUST NOT 使用 `background-clip:text` / `linear-gradient`（见 §2.9） |
| 算法 | 1) 用 `Range.getClientRects()` 获取每个词 span 的 `top`；2) 按 `top` 容差 2px 分行；3) 行内按 `left` 归一化得 `p ∈ [0,1]`；4) `color = lerp(startColor, endColor, p)`，色标取 CSS 变量 `--rdx-bl-a` / `--rdx-bl-b` |
| 重算时机 | 首屏渲染完成后；`resize` 事件（debounce 120ms）；F3 开关变更后 |
| 范围 | 仅正文段落。**MUST NOT** 作用于标题、表格、代码、引用标记 |
| 混合 | 占用 `color` 通道 → 与 F1 **互斥**（见 §6.2） |
| 已知坑 | 词级 color 需写入 inline style（`span.style.color`），会使 DOM 无法完全去脏（C9）→ 关闭时必须清空 `style` 属性并移除 class |

### §5.3 F3 意群断句

| 项 | 规范 |
|---|---|
| 断点来源 | 优先 compromise 短语边界；边界识别规则（SHOULD）：`prep` / `conj` / 关系代词（`which,that,who,where,when`）前可断；chunk 长度约束 `2 ≤ 词数 ≤ 6`；MUST NOT 在 `det`+`noun` 之间断 |
| 形态 | **Reading View 硬断行**（插入 `<br>`）；**Editor 只做软提示**（意群边界加 class `rdx-chunk-start`，不改布局） |
| 编辑器 | MUST NOT 插入 widget `<br>`（C3） |
| 排除 | 标题、列表项首行缩进区、表格、代码（C7） |
| 参数 | `--rdx-chunk-gap`（`<br>` 后继段缩进，默认 0.8em，可选 0） |
| 已知坑 | `<br>` 会被复制粘贴带走；导入导出笔记时可能被持久化 → 必须只在渲染层插入，MUST NOT 修改源文档 |

### §5.4 F4 专注遮罩 + 渐进披露

| 项 | 规范 |
|---|---|
| 焦点来源 | Reading: 视口中心线命中的块（`scroll` + rAF 节流）；SHOULD 支持 `pointermove` 悬停块覆盖。Editor（P4）：`state.selection` 所在行块 |
| 作用粒度 | **块级**（`p` / `li` / `blockquote` 内段落 / `h1-h6`）。MUST NOT 作用于行内 span |
| 淡化方式 | 非焦点块 `color-mix(in oklab, currentColor 30%, transparent)`（夜间主题用同式）；MAY 叠加 `opacity: .25` |
| 性能 | MUST NOT 逐块增删 class；用父容器 `data-rdx-focus="<blockId>"` + CSS 邻接选择器，或一次性 `Set` 差量更新 |
| 渐进披露 | 默认关闭。开启后仅显示焦点块 ±1 块，其余 `display:none`；MUST 提供"按 J 展开下一块"快捷键 |
| 无障碍 | 遵循 `prefers-reduced-motion`；`@media print` 强制关闭（C10） |
| 已知坑 | 开启后必须提升 F1/F2 的颜色饱和补偿（`--rdx-contrast-boost: 1.2`），否则颜色分档不可辨 |

### §5.5 F5 仿生阅读

| 项 | 规范 |
|---|---|
| 前缀长度 | `k = ceil(len * 0.42)`；`len ≤ 3` → `k = len`（全粗）；`len ≥ 12` → `k = 5` 封顶 |
| 分词 | `Intl.Segmenter('en', {granularity:'word'})`；不可用则回退 `/[\p{L}\p{N}'’-]+/u` |
| 边界 | 标点/引号不计入 `len`；连字符复合词按 `-` 分段各自取前缀；全大写缩写（`U.S.`、`NASA`）整词不拆 |
| 渲染 | 仅对前缀区间加 class `rdx-bio`；MUST NOT 输出第二个"后半段"span（省装饰） |
| 样式 | `font-weight: 700` + `font-synthesis: none`；SHOULD 提供 `--rdx-bio-mode: weight | color`，`color` 模式用 `color: var(--rdx-bio-color)` 避免 reflow |
| 顺序 | 管线 STAGE 2，早于 F3 |
| 已知坑 | 字重变化引起 reflow → 若用户字体不支持 700，回退 `-webkit-text-stroke: .02em` |

### §5.6 设置与交互

| 项 | 规范 |
|---|---|
| 存储 | `data.json`，字段见 §5.7 |
| 入口 | 设置页 / 命令面板（`Toggle reading preset`、`Cycle preset`、`Toggle F5`）/ 状态栏文本显示当前预设名 |
| 作用域 | SHOULD 支持 frontmatter `reading-aids: [bionic, focus]`；解析失败静默忽略，不报错 |
| 切换 | 预设切换 MUST 原子化：先关闭旧效果并清理 DOM，再应用新效果 |

### §5.7 配置默认值

```json
{
  "preset": "scan",
  "features": { "bionic": true, "focus": true, "beeline": false, "pos": false, "chunk": false },
  "bionic": { "ratio": 0.42, "mode": "weight", "maxPrefix": 5 },
  "beeline": { "colorA": "#1a1a1a", "colorB": "#8fa6c4" },
  "pos": { "scope": "content", "colorize": true },
  "chunk": { "maxWordsPerChunk": 6, "minWordsPerChunk": 2, "gap": "0.8em" },
  "focus": { "dimLevel": 0.3, "progressive": false, "disableInEditor": true },
  "editorSupport": false
}
```

---

## §6 混合规则（USECASE-A 核心）

### §6.1 判定表（两两组合，MUST 按此执行）

| 组合 | 判定 | 机制理由 | 强制行为 |
|---|---|---|---|
| F5 + F1 | ALLOW | 字重 vs 颜色，不同通道 | 无 |
| F5 + F4 | ALLOW | 无属性交集 | 无 |
| F5 + F3 | ALLOW（有顺序锁） | 布局与字宽有依赖 | F5 必须先于 F3 |
| F1 + F3 | ALLOW | 颜色 vs 布局 | 无 |
| F1 + F4 | ALLOW | 需对比补偿 | 启用 `--rdx-contrast-boost` |
| F3 + F4 | ALLOW（有顺序锁） | 断行改变块高度 | F4 最后执行 |
| F2 + F4 | ALLOW | 颜色 vs 可见性 | 同 F1+F4 补偿 |
| **F1 + F2** | **DENY** | 同占 `color` 通道；F2 逐词写 inline color 会覆盖 F1 的 class 色 | 开启其一时自动关闭另一；设置页禁用该组合的勾选态 |
| **F2 + F3** | **DENY** | F3 把行切到 2~3 词，F2 的行内渐变信息量归零，效果互相抵消 | 同 F1+F2 处理 |
| **F2 + F5** | **DENY** | 认知机制相反（横向扫读 vs 词首注视点）；F5 若为 `color` 模式则升级为硬冲突 | 同 F1+F2 处理 |

### §6.2 F2 独占规则（简化为单条硬规则）

> **F2 一旦启用，`color` 通道归其独占：F1 MUST 关闭；F3、F5 一并关闭（因 §6.1 三行 DENY）。**

实现约束：`RenderPlanner` 在入口做校验，检测到 `features.beeline && (features.pos || features.chunk)` 时 MUST 自动修复配置并 `console.warn`，MUST NOT 静默产出冲突渲染。

### §6.3 预设（MUST 只有这三个 + custom）

| preset | features 组合 | 目标场景 |
|---|---|---|
| `scan` 快速扫读 | F5 + F4 | 日常浏览材料 |
| `decode` 精读解码 | F1 + F3 + F4 | 拆长难句 / 语法结构 |
| `flow` 流畅连贯 | F2 + F4 | 大量泛读 |
| `custom` | 用户自选，受 §6.1 约束 | — |

MUST NOT 提供"5 个独立 toggle 全开"的默认路径；设置页在 UI 层阻止产生非法组合。

### §6.4 区间合并（USECASE-A 必须）

```text
输入: 多个 Span[]（来自 F1/F5，已排除 F2）
1. 收集全部端点 → 排序去重 → 最小分段边界
2. 每段求覆盖它的 cls 并集
3. 相邻段 cls 相同的合并
4. 断言: 输出有序、无重叠、数量 ≤ 1.2 × token 数
```

违反断言即视为实现缺陷，MUST 修复后再进入 §9 验收。

### §6.5 冲突裁决优先级（`custom` 下调参冲突时）

1. C1–C10 平台约束 > 2. §6.1 判定表 > 3. 预设默认 > 4. 用户自定义参数。

---

## §7 单项模式（USECASE-B）

### §7.1 形态决策

MUST 单一插件 + `features: Set`；**MUST NOT 拆成 5 个插件**。理由（写入代码注释即可）：Obsidian 插件间无法协商装饰优先级，混装必然 CSS 打架；共享 `BlockAnalysis` 缓存可避免重复分词。

### §7.2 单项能力裁剪矩阵

| 单项 | 需 NLP | 需 Editor 装饰 | Reading 后处理即可用 | 实现要点 |
|---|---|---|---|---|
| F5 | 否 | 否 | 是 | 最简，优先做 |
| F4 | 否 | 否 | 是 | 纯 CSS + 少量事件 |
| F1 | 是 | 否 | 是 | compromise 懒加载 |
| F3 | 强依赖（可用启发式） | 否（Editor 仅软提示） | 是 | `<br>` 插入 |
| F2 | 否 | 否 | 是 | 需 rect 测量 |

单项模式下 MUST 跳过 §6.4 合并与 §6.1 校验（fast path）。

### §7.3 懒加载

`compromise` MUST 动态 `import()`，仅在 `features.pos || features.chunk` 为真时加载。MUST NOT 进入主 bundle 的同步依赖。

---

## §8 阶段与门禁

| 阶段 | 交付 | 门禁（不通过不得进入下一阶段） |
|---|---|---|
| P1 | 插件骨架 + 设置存储 + F5 + F4（Reading only） | A1、A2、A7 |
| P2 | F1 + F3 | A3、A4、A6 |
| P3 | F2 | A5、A8 |
| P4 | 预设 + 状态栏 + frontmatter + 排除区加固 + 暗色主题 | A9、A10 |
| P5（可选） | Editor 侧 F5 / F1 | A11、A12 |

P1 阶段 MUST NOT 触碰 CM6（避免过早引入双通道复杂度）。

---

## §9 验收断言（可机器检查）

| ID | 断言 |
|---|---|
| A1 | 开启 F5 后，正文段落中 `len≥4` 的词被 `rdx-bio` 覆盖比例 ≥ 95%；`pre`/`code` 内覆盖 = 0 |
| A2 | 关闭 F5/F4 后，容器内无 `rdx-*` class、无残留 `<span>`、文本节点与原 DOM 一致（用序列化文本比对） |
| A3 | 开启 F1 后，虚词类 `rdx-pos-prep/conj/det/pron` 出现次数 = 0 |
| A4 | 开启 F3 后，`<br>` 不出现在 `pre`、`code`、`table`、`mjx-container` 内 |
| A5 | 开启 F2 后，每段首词与末词的 `style.color` 不相等（渐变生效）；`resize` 后颜色被重算（记录重算次数 ≥ 1） |
| A6 | 5k 词文档滚动 10 秒，Performance 面板无 > 50ms 长任务 |
| A7 | 同时请求 F1+F2 时，运行结果只保留一个颜色通道效果，且 `console.warn` 触发一次 |
| A8 | 打印预览中 F4、F2 效果不生效（`matchMedia('print')` 断言） |
| A9 | 三个预设切换后，非法组合出现次数 = 0；`data.json` 与实际渲染状态一致 |
| A10 | 暗色主题下，`--rdx-*` 变量全部有取值（无 fallback 到空）；F1 颜色对比度 ≥ 3:1 |
| A11 | Editor 侧 F5 开启后，输入任意字符不出现装饰错位；光标位置与选区不因装饰变动 |
| A12 | 打开含表格/LaTeX/代码/嵌入块的笔记，Editor 侧无异常抛错 |

---

## §10 禁止事项汇总（MUST NOT）

1. 在 Live Preview 中手动包裹/插入 DOM 节点（C2）。
2. 编辑器内用 widget 实现换行（C3）。
3. 打包自带 `@codemirror/*` / `@lezer/*`（C4）。
4. 缓存屏幕坐标/rect（C5）。
5. 全局覆盖 CSS 变量或对 `.markdown-*` 写 `!important`（C6）。
6. 修改源文档内容来实现断行或高亮（必须纯渲染层）。
7. 用 `background-clip:text` 实现 F2（§2.9）。
8. 同时启用 F1+F2、F2+F3、F2+F5（§6.1）。
9. 在编辑器侧硬断行（§5.3）。
10. 引入大模型 API / ONNX / 远程 NLP 服务（§1.2）。
11. 提供"5 开关全开"的默认预设（§6.3）。
12. 逐块增删 class 实现 F4（§5.4 性能条款）。

---

## §11 常量与术语

| 术语 | 定义 |
|---|---|
| STAGE | §4 管线的固定执行步，顺序不可变 |
| IR / RenderPlan | §3 数据契约，双适配器唯一输入 |
| 通道 | 视觉属性分类：`font-weight` / `color` / `background·underline` / `layout` / `visibility` |
| DENY 组合 | §6.1 中标禁止同时启用的组合，由 RenderPlanner 强制修复 |
| 排除区 | §2 C7 所列不可处理区域 |

---

## §12 未决项（按此默认值实施，MUST NOT 自行发挥）

| ID | 未决问题 | 默认采用 |
|---|---|---|
| Q1 | Live Preview 光标行的装饰 class 是否随源码展开偏移 | 假设"不偏移"，P5 阶段实测；若偏移则 Editor 侧只做整行 class 降级 |
| Q2 | 移动端 postProcessor 的 wrap 行为是否一致 | 本期不承诺，P5 后再测 |
| Q3 | 第三方主题 `!important` 是否压制 F5 字重 | 用 `-webkit-text-stroke` 兜底 |
| Q4 | `content-visibility: auto` 与阅读视图滚动是否冲突 | 默认启用，出现焦点计算异常时关闭 |
*（内容由AI生成，仅供参考）*
*（内容由AI生成，仅供参考）*
