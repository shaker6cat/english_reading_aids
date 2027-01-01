#!/usr/bin/env python3
"""
VSTF 句法候选服务（spaCy 依存分析）— v3 结构契约

演进：
  v1 只给「候选 offset 白名单 + 仅作诊断的 level」，spaCy 只决定「哪里允许断」，
  真正决定「断在哪里」的仍是 6 词窗口（架构审查 2026-12-30 的结论）。
  v2 输出 span / kind / strength 与权威 level，插件改走服务专属规划器。
  v3（2026-12-31）把 spaCy 的结构判别力全部交出去：
    - 连续 score（0..1）：由成分类型、真 subtree 词数、依存距离、标点等结构特征
      合成，替代 5 档整数 strength。离线金标校准 AUC 0.868（单特征最好 0.790）。
    - constituent / spanWords：真实 token.subtree 区间，替代「下一个强候选 offset」近似。
    - levelRole：clause / trunk / inherit。只有从句与主干能改变缩进层级；
      pp / coord / punct / plain 一律 inherit（继承上一行），杜绝版式断点污染阶梯。
    - sentences：doc.sents 的真实句界，替代插件侧标点正则。
    - /config：打分权重与阈值版本化、可热更新；/health 暴露契约版本与配置版本。

职责边界：服务端掌握完整依存树并负责「结构信息 + 判别式打分」，插件侧负责
「版式节奏（每行目标词数）与 DOM 落地」。词数节奏不再是非语言学约束，而是
意群阅读的呈现目标（每行 3–6 词）；断点选点完全由结构分数驱动。

API:
  GET  /health      -> {status, model, spacy_version, maxLevel, contract, configVersion}
  GET  /config      -> 当前生效配置
  PUT  /config      -> 合并配置补丁，返回新版本
  POST /candidates  -> {candidates:[{offset, level, dep, token, hard, root,
                                    span, kind, strength, score, constituent,
                                    spanWords, levelRole}],
                        sentenceCount, sentences:[[start,end]], atoms, meta}
       请求体 {text: str, overrides?: object}

层级语义（与 vstf.ts 的 VSTF_MAX_LEVEL=3 对齐）：
  level 0 = 主句（段首行）；level N = 该从句成分沿依存路径嵌套了 N 层，封顶 3。
  level 是权威层级且可升可降；inherit 型断点不改变层级。
"""
from __future__ import annotations

import os
from typing import List, Optional

import spacy
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

MAX_LEVEL = 3
MAX_TEXT_LEN = 20000

# 会引入一层缩进的依存关系（成分性关系）
INDENT_DEPS = {
    "advcl",      # 状语从句
    "acl",        # 定语从句（含 that 引导）
    "relcl",      # 关系从句
    "xcomp",      # 开放补足语（不定式等）
    "ccomp",      # 从句补足语
    "csubj",      # 从句主语
}

# 从句类关系：引导词与其中心谓词属于同一层，路径上连续出现时必须合并计一层。
# 典型重复：mark(after) -> advcl(exposed)、relcl(that) -> acl(ordered)。
CLAUSE_DEPS = {
    "advcl", "acl", "relcl", "ccomp", "xcomp", "csubj", "mark",
}

# 并列结构不增加层级
COORD_DEPS = {"cc", "conj", "preconj"}

# S16：真正引入缩进层级的从句边。`mark`（引导词 that/if/after…）不属于其中 ——
# 它与中心谓词同层；旧实现靠「相邻从句边合并」间接抵消，会把真正的嵌套
# （relcl 之内的 ccomp）也压成同一层。
CLAUSE_LEVEL_DEPS = INDENT_DEPS | {"csubjpass"}

# 这些关系不作为断点候选（单独一个副词/补语构成缩进块会让版式碎片化）
NON_CANDIDATE_DEPS = {"npadvmod", "oprd", "attr", "dative"}


def _load():
    name = os.environ.get("VSTF_SPACY_MODEL", "en_core_web_sm")
    try:
        return spacy.load(name)
    except OSError:
        # 模型缺失时给出可执行的修复提示，而不是静默崩溃
        raise SystemExit(
            f"未找到 spaCy 模型 {name}。请执行：\n"
            f"  python -m spacy download {name}\n"
            f"或安装离线 whl：\n"
            f"  pip install https://github.com/explosion/spacy-models/releases/download/"
            f"{name}-3.8.0/{name}-3.8.0-py3-none-any.whl"
        )


nlp = _load()
app = FastAPI(title="VSTF Syntax Service", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── v3：版本化配置（打分权重与阈值）──────────────────────────────────────
# 权重来源：2026-12-31 用 61 项人工金标 / 170 个候选做的特征判别力分析，
# 网格校准后 AUC 0.868。配置可通过 /config 热更新，评估脚本能直接扫参数出对照表。
CONFIG: dict = {
    "version": "v3.0",
    "contract": "v3",
    "senseThreshold": 0.45,
    "layoutTargetWords": 6,
    "score": {
        "kind": {"clause": 0.55, "pp": 0.28, "coord": 0.22, "punct": 0.30,
                 "trunk": 0.62, "plain": 0.02, "chunk": 0.02},
        "dep": {"mark": 0.13, "prep": 0.04, "relcl": -0.08, "nsubj": 0.05,
                "aux": -0.10, "ROOT": -0.20, "acl": 0.06, "det": -0.12,
                "cc": 0.02, "ccomp": 0.05, "advcl": 0.06},
        "tag": {"WDT": 0.10, "WP": 0.10, "IN": 0.02, "VBD": -0.12,
                "DT": -0.10, "MD": -0.06, "VBZ": -0.08},
        "subHi": 0.06, "subMid": 0.04, "subZero": -0.08,
        "depDist": 0.03, "finiteIn": -0.10, "punct": 0.03, "subtree": 0.06,
    },
}


def _config_from(overrides: Optional[dict]) -> dict:
    """请求级 overrides 浅合并到全局 CONFIG（不修改全局，避免并发串味）。"""
    if not overrides:
        return CONFIG
    cfg = {**CONFIG, "score": {**CONFIG["score"]}}
    for key, value in overrides.items():
        if key == "score" and isinstance(value, dict):
            for k, v in value.items():
                if k in ("kind", "dep", "tag") and isinstance(v, dict):
                    cfg["score"][k] = {**cfg["score"][k], **v}
                else:
                    cfg["score"][k] = v
        else:
            cfg[key] = value
    return cfg


class ConfigPatch(BaseModel):
    patch: dict = Field(default_factory=dict)


@app.get("/config")
def get_config():
    return CONFIG


@app.put("/config")
def put_config(body: ConfigPatch):
    global CONFIG
    merged = _config_from(body.patch)
    old = CONFIG.get("version", "v3.0")
    try:
        major, minor = old.lstrip("v").split(".")
        merged["version"] = f"v{major}.{int(minor) + 1}"
    except (ValueError, AttributeError):
        merged["version"] = old
    CONFIG = merged
    return CONFIG


class CandidatesRequest(BaseModel):
    text: str = Field(default="", description="待分析的段落或句子文本")
    overrides: Optional[dict] = Field(default=None, description="请求级配置覆盖")


class Candidate(BaseModel):
    offset: int       # 相对 text 的字符偏移（块起始位置）
    level: int        # 缩进层级 0..MAX_LEVEL（v2：权威层级，可升可降）
    dep: str          # spaCy 依存关系名（句读边界为 punct / root）
    token: str        # 该块起首词
    hard: bool = False  # 硬断点：插件侧不得用词数窗口把它合并掉
    root: bool = False  # 是否主句核心谓语（ROOT）锚点，层级回到主干（0）
    # ── v2 结构契约 ──
    span: List[int] = Field(default_factory=list)  # 成分区间 [start, end)，半开
    kind: str = "plain"   # trunk / clause / coord / pp / punct / chunk / plain
    strength: int = 0     # 断点强度 0..4（4 最强）；v2 兼容字段，v3 由 score 取代
    # ── v3 结构契约 ──
    score: float = 0.0    # 连续判别分 0..1（由 spaCy 结构特征合成），选点唯一依据
    constituent: List[int] = Field(default_factory=list)  # 真 subtree 区间 [start, end)
    spanWords: int = 0    # 真成分词数（非空格 token 数）
    levelRole: str = "inherit"  # clause / trunk / inherit：只有前两者可改变缩进层级
    # ── v3 结构契约（S18）──
    leftBad: bool = False  # 断点左邻词是否「不能收尾」（依存判断：det/mark/aux/cc/prt/带补语 prep/关系代词）

    def with_structure(self, span: List[int], kind: str, strength: int) -> "Candidate":
        self.span = span
        self.kind = kind
        self.strength = strength
        return self

    def with_v3(self, score: float, constituent: List[int], span_words: int, level_role: str) -> "Candidate":
        self.score = score
        self.constituent = constituent
        self.spanWords = span_words
        self.levelRole = level_role
        return self


class Atom(BaseModel):
    """原子名词块：区间 [start, end) 内部禁止断行。"""

    start: int
    end: int


class CandidatesResponse(BaseModel):
    candidates: List[Candidate]
    sentenceCount: int
    atoms: List[Atom] = Field(default_factory=list)
    # ── v3 ──
    sentences: List[List[int]] = Field(default_factory=list)  # doc.sents 真实句界
    meta: dict = Field(default_factory=dict)


# spaCy 对「名词 + 分词短语」（the eminence, raised about ... / the gates, forged by ...）
# 有时不给 acl/advcl，而给一个语义为空的 dep。这类位置的起始词是 VBN/VBG 分词，
# 语法上等价于关系小句 / 状语小句，必须当作 acl 处理，否则候选会整块缺失
# （实测：`The palace stood on an eminence, raised about thirty paces...` 里的 raised 曾完全不出现）。
PARTICIPIAL_TAGS = {"VBN", "VBG", "VBD", "VBP", "VB", "VBZ"}

# 句读标点：其后的成分起首位置是天然的意群边界。
# 服务端主动把这些位置作为候选返回（dep='punct'），而不是让插件侧自己扫标点——
# 否则「服务候选稀疏」时插件只能漏断，出现 `and secret passage; every square had a communication`
# 这种跨分句长行（实测段 9）。层级仍由真实依存路径给出，标点只提供边界位置。
CUT_PUNCT = {",", ";", ":", "—", "–"}

# 硬断点标点：分号 / 冒号 / 破折号之后的成分**必须另起一行**，不允许被插件侧词数窗口
# 吸收合并。依据：分号在英语中相当于半个句号，是两个并列/并列从句的交界；
# 破折号引导的是插入语或非限制性定语从句，粘在后文会让一行横跨半屏（实测段 2）。
HARD_PUNCT = {";", ":", "—", "–"}

# 逗号后紧跟关系代词时同样是硬断点：`..., who expect ...` 是两个定语从句的交界，
# 合并会让前一句的收尾与后一句的引导词挤在同一行（实测段 1）。
# 仅认 wh- 限定词/代词形态，避免把指示代词 that（DT）误当关系代词。
RELATIVE_TAGS = {"WDT", "WP", "WP$"}

# 限定谓语的判定已改走 morph（VerbForm=Fin，见 _is_finite / _morph_fin）：
# 旧 CLAUSE_VERB_TAGS={VB,VBD,VBP,VBZ} 词形白名单区分不了祈使与 to 不定式，S19 移除。

# 原子名词块长度上限（字符）：`Prince of Abyssinia`(19) / `the father of waters`(21) /
# `the promises of youth`(21) 这类「名词 + of + 名词」是完整名词短语，
# 在此阈值内禁止从内部断行；超过上限的长名词块不保护，否则会失去断行机会。
# 取 30 而非更大值是有意的：`the fourth son of the mighty Emperor`(36) 必须**不**被保护，
# 因为 `Rasselas was the fourth son / of the mighty Emperor` 是正确的意群边界。
ATOM_MAX_CHARS = 30

# ── v2 结构契约：成分类型与断点强度 ──────────────────────────────────────
# 强度是「句法边界的可靠程度」，与词数距离解耦：
#   4 trunk  主句主干谓语（层级必须回落到 0）
#   3 clause 从句引导（relcl / acl / advcl / ccomp / xcomp / csubj / mark）
#   2 coord  并列结构、pp 介词短语（真实意群边界，但弱于从句）
#   1 punct  句读标点后的边界
#   0 chunk / plain  兜底锚点（谓词自身起点、名词块起点）
# 插件侧的新规划器按「强度降序 → 同强度最靠左」选点，窗口只作约束。
CLAUSE_KINDS = {"advcl", "acl", "relcl", "ccomp", "xcomp", "csubj", "csubjpass", "mark"}
KIND_STRENGTH = {"trunk": 4, "clause": 3, "coord": 2, "pp": 2, "punct": 1, "chunk": 0, "plain": 0}
MAX_STRENGTH = 4


def _candidate_kind(dep: str, is_root: bool = False) -> str:
    """把 dep 归一化为成分类型；root 锚点独立成 trunk。"""
    if is_root or dep == "root":
        return "trunk"
    base = dep.split(":")[0]
    if base in CLAUSE_KINDS:
        return "clause"
    if base in COORD_DEPS:
        return "coord"
    if base in {"prep", "agent"}:
        return "pp"
    if base == "punct":
        return "punct"
    if base == "chunk":
        return "chunk"
    return "plain"


def _candidate_strength(kind: str, hard: bool) -> int:
    return min(MAX_STRENGTH, KIND_STRENGTH.get(kind, 0) + (1 if hard else 0))


# （S19：_RELATIVE_WORDS / _SUBORDINATING_WORDS 词表已移除，判定改走
# spaCy 信号 —— dep=mark 覆盖全部从属连词，tag WDT/WP/WP$/WRB 覆盖全部
# 关系代词与 wh- 副词，见 _spine_verbs 与 _assign_v3 两处调用点。）

# ── S14：把 spaCy 已有信号吃干吃净 ─────────────────────────────────────────
# token.morph（VerbForm=Fin/Inf/Part）比 tag 集合更可靠：
#   - tag=VB 既可能是限定（祈使/虚拟）也可能是 to 不定式 / 助动词后原形；
#   - 倒装/助动词后实义动词会被标成 Inf（did the public realize → realize 是 VerbForm=Inf）。
FINITE_AUX_DEPS = {"aux", "auxpass"}
CLAUSE_HEAD_DEPS = {"advcl", "acl", "relcl", "ccomp", "xcomp", "csubj", "csubjpass"}


def _morph_fin(tok) -> bool:
    return "Fin" in tok.morph.get("VerbForm", [])


def _is_finite(tok) -> bool:
    """限定谓语（含「限定助动词 + 非限定实义动词」构成的复合谓语）。"""
    if tok.pos_ not in {"VERB", "AUX"}:
        return False
    vf = tok.morph.get("VerbForm", [])
    if "Fin" in vf:
        return True
    if "Inf" in vf or "Part" in vf:
        # did realize / has reshaped / was released：限定信息在助动词上
        return any(ch.dep_ in FINITE_AUX_DEPS and _morph_fin(ch) for ch in tok.children)
    return tok.tag_ in {"VBD", "VBP", "VBZ"}


def _is_clause_verb(tok) -> bool:
    """能承担从句/主句谓语的动词（排除 aux 本身）。

    S19：tag 白名单（CLAUSE_VERB_TAGS）已被 morph 判据取代 ——
      - VBD/VBP/VBZ 即 VerbForm=Fin，由 _is_finite 覆盖；
      - VB 词形无法区分祈使（Fin）与 to 不定式 / 助动词后原形（Inf），
        按 morph 走：走到这里时 _is_finite 已为 False，即 VB=Inf / VBN / VBG
        且无限定助动词，都是非限定谓语，不该再按「限定谓语」对待。
    """
    if tok.pos_ not in {"VERB", "AUX"} or tok.dep_ in FINITE_AUX_DEPS:
        return False
    if _is_finite(tok):
        return True
    # sm 会把过去式主句谓语误标成 VBN（`... slowly lost its focus` 的 lost）：
    # 既然是整句 ROOT，就按主句谓语处理，不能让主干层级丢失。
    return tok.dep_ == "ROOT" and tok.pos_ == "VERB"


def _clause_head(tok):
    """若 tok 是助动词，返回它所属的实义谓语；否则返回自身。"""
    if tok.dep_ in FINITE_AUX_DEPS and tok.head is not None and tok.head is not tok:
        return tok.head
    return tok


def _clause_anchor_info(tok):
    """tok 是否领起一个从句：返回 (clause_dep, clause_head)；否则 (None, None)。

    覆盖两类容易漏的从句起首（G2/G5 根因）：
      - 非限定谓词直接起首（`, having reviewed ...`, `, exhausted by ...`）：tok 自身 dep=advcl/acl；
      - 助动词起首（`was released` / `has reshaped`）：tok dep=aux/auxpass，其 head 才是从句谓词。
    """
    head = _clause_head(tok)
    base = _effective_dep(head).split(":")[0]
    if base in {"advcl", "acl", "relcl", "ccomp", "xcomp", "csubj", "csubjpass"}:
        return base, head
    if base == "mark":
        h2 = head.head
        if h2 is not None and h2 is not head:
            b2 = _effective_dep(h2).split(":")[0]
            if b2 in {"advcl", "acl", "relcl", "ccomp", "xcomp", "csubj", "csubjpass"}:
                return b2, h2
        return "advcl", head
    return None, None


def _has_own_subject(tok) -> bool:
    return any(ch.dep_ in {"nsubj", "nsubjpass", "expl"} for ch in tok.children)


def _coord_clause_target(tok):
    """协调连词（cc/preconj/advmod CCONJ）后面是否跟着「带自己主语的并列分句」。

    `He arrived and she left.` / `..., yet it imposes ...`：
    en_core_web_sm 把 and 挂在第一个 conjunct 上、把 left 标成 conj，
    只看 conj 会漏掉「并列分句应另起一行且回到父句层级」。返回那个 conj 谓词。
    """
    if tok.pos_ != "CCONJ":
        return None
    head = tok.head
    if head is None or head is tok:
        return None
    for ch in head.children:
        if ch is tok or ch.i <= tok.i or ch.dep_ != "conj":
            continue
        if ch.pos_ in {"VERB", "AUX"} and _has_own_subject(ch):
            return ch
    return None


def _find_main_predicate(sent):
    """主句谓语修复：ROOT 不是谓词时（`Ye who listen ... attend ...` 的 ROOT=Ye），
    从限定动词里找回真正的主句谓语。

    sm 在「呼语/主语 + 多重定语从句 + 谓语」这种古英语长句上会把 ROOT 判给主语名词，
    把真谓语（attend）挂成 conj。判据只用 spaCy 输出：
      · pos=VERB 且是限定谓语（_is_clause_verb：morph VerbForm=Fin 或 ROOT 兜底）；
      · 自身 dep 不在从句类标签里（relcl/acl/advcl/ccomp/xcomp/csubj*/parataxis）；
      · 自己没有主语（nsubj/nsubjpass/expl/csubj*）—— 有主语说明它已是某个从句的谓语；
    多个候选时取子树最大者（并列分句共享主语，不会两个候选都无主语）。
    返回 token 或 None。
    """
    root = sent.root
    if root is None:
        return None
    if root.pos_ in {"VERB", "AUX"} and _is_clause_verb(root):
        return root
    best = None
    best_size = -1
    sub_deps = {
        "relcl", "acl", "advcl", "ccomp", "xcomp", "csubj", "csubjpass", "parataxis",
    }
    for t in sent:
        if t.is_space or t.pos_ != "VERB" or not _is_clause_verb(t):
            continue
        base = _effective_dep(t).split(":")[0]
        if base in sub_deps:
            continue
        if any(
            ch.dep_ in {"nsubj", "nsubjpass", "expl", "csubj", "csubjpass"}
            for ch in t.children
        ):
            continue
        size = len(list(t.subtree))
        if size > best_size:
            best, best_size = t, size
    return best


def _main_pred_map(doc) -> dict:
    """{句首 token.i: 主句谓语}（只登记 ROOT 非谓词、经 _find_main_predicate 修复的句子）。"""
    cached = doc.user_data.get("vstf_main_pred")
    if cached is not None:
        return cached
    m = {}
    for sent in doc.sents:
        root = sent.root
        if root is None:
            continue
        if root.pos_ in {"VERB", "AUX"} and _is_clause_verb(root):
            continue
        mp = _find_main_predicate(sent)
        if mp is not None:
            m[sent.start] = mp
    doc.user_data["vstf_main_pred"] = m
    return m


def _main_pred_of(tok):
    try:
        sent = tok.sent
    except Exception:
        return None
    return _main_pred_map(tok.doc).get(sent.start)


# 固定多词功能短语：内部不可断行（`because of` / `according to` / `such as`）。
# 比较结构 `more than` / `rather than` 刻意不收：than 领起的比较从句本身是语义断点。
FIXED_PHRASES = {
    ("because", "of"), ("due", "to"), ("owing", "to"), ("instead", "of"),
    ("in", "spite", "of"), ("in", "front", "of"), ("in", "case", "of"),
    ("in", "terms", "of"), ("in", "addition", "to"), ("with", "respect", "to"),
    ("on", "behalf", "of"), ("regardless", "of"), ("apart", "from"),
    ("except", "for"), ("prior", "to"), ("thanks", "to"), ("according", "to"),
    ("as", "well", "as"), ("as", "long", "as"), ("as", "soon", "as"),
    ("as", "far", "as"), ("as", "if"), ("as", "though"), ("even", "though"),
    ("even", "if"), ("such", "as"), ("in", "order", "to"), ("in", "order", "that"),
    ("so", "that"), ("so", "far", "as"), ("as", "to"), ("as", "for"),
    ("along", "with"), ("together", "with"), ("compared", "with"), ("compared", "to"),
    ("up", "to"), ("out", "of"), ("next", "to"), ("based", "on"),
    ("at", "least"), ("no", "longer"),
}


def _prep_rel_clause(tok):
    """`in whose dominions ... begins` / `of which the summits overhang`：
    介词 + 关系代词领起的定语 / 状语从句。返回从句谓语 token，否则 None。

    sm 把介词挂在从句谓语上、把关系代词挂在介词的名词宾语上（`in(prep) - whose(poss)
    - dominions(pcomp)`），于是候选落在介词上时只被记成 pp / inherit，从句层级丢失；
    句首的介词其实是整个从句的起点（`in whose dominions` 一体领起），应按从句锚点处理。
    """
    if tok.dep_ not in {"prep", "agent"} or tok.i + 1 >= len(tok.doc):
        return None
    nxt = tok.nbor(1)
    if nxt.tag_ not in RELATIVE_TAGS:
        return None
    head = tok.head
    if head is None or head is tok or head.pos_ not in {"VERB", "AUX"}:
        return None
    if not _is_clause_verb(head):
        return None
    if _effective_dep(head).split(":")[0] not in {"relcl", "acl", "advcl"}:
        return None
    return head


def _comparative_clauses(doc):
    """than 引导的比较从句。

    en_core_web_sm 常把 than 判成 prep，把比较从句主语当作 pobj：
        than(prep) → specification(pobj) → required(acl) → last year
    识别出从句谓语后：
      - 在 than 处建立 clause 锚点（真实语义边界，层级 = 从句谓语层级）；
      - 从句内部的 acl 谓语不再单独成为语义锚点（否则 `than the specification` / `required last year` 被拆开）。
    返回 (marker_offsets: {than_offset: (verb_tok, level)}, inner_verb_offsets: set)。
    """
    markers = {}
    inner = set()
    for tok in doc:
        if tok.text.lower() != "than":
            continue
        verb = None
        if tok.dep_ == "prep":
            pobj = next((ch for ch in tok.children if ch.dep_ == "pobj"), None)
            if pobj is not None:
                verb = next(
                    (ch for ch in pobj.children
                     if ch.dep_ in {"acl", "relcl"} and ch.pos_ in {"VERB", "AUX"}),
                    None,
                )
        if verb is None:
            for t in tok.subtree:
                if t is tok:
                    continue
                if t.dep_.split(":")[0] in {"advcl", "ccomp", "acl", "relcl", "xcomp"} and _is_clause_verb(t):
                    verb = t
                    break
        if verb is None:
            continue
        markers[tok.idx] = (verb, _indent_level(verb))
        inner.add(verb.idx)
    return markers, inner

def _spine_verbs(doc) -> set:
    """主句主干谓语（spine）：修正 en_core_web_sm 在中心嵌套长句上的 ROOT 误判。

    `The scientist who led the team that discovered ... published her findings.`
    模型把 ROOT 判给名词 scientist，把真正的谓语 published 判成 ccomp / relcl。
    英语中心嵌套里主句谓语落在所有从句之后，因此取「最后一个限定动词」，
    并只在句中存在 ≥2 处从句标记时启用（普通短句 / 单层状语从句不启用）。
    若该动词自己的主语/引导词是关系词或从属连词，说明它确实是某个从句的谓语，放弃。

    **必须按句计算**：插件一次 /candidates 请求发的是整段（可能含多句），
    若对整个 doc 只取一个 spine，首句的主干会被后续句子抢走。
    返回的是 offset 集合，供主循环按 tok.idx 命中。
    """
    finite = {"VBD", "VBP", "VBZ"}
    clause_verb_tags = {"VB", "VBD", "VBP", "VBZ"}
    out = set()
    # 名词块长度（doc.noun_chunks）：长主语触发「主谓分界」主干锚点（G7）。
    nc_len = {}
    try:
        for ch in doc.noun_chunks:
            nc_len[ch.root.i] = len([t for t in ch if not t.is_space])
    except Exception:
        pass
    for sent in doc.sents:
        toks = list(sent)
        # 句首字符偏移：clause_start 是文档偏移，判断「主语是否在句首」必须相对句首，
        # 不能与 0 比较（否则同一段落第二句起会失去锚点，行为随位置漂移）。
        sent_start = next((t.idx for t in toks if not t.is_space), 0)
        # 限定动词序列以 morph 的 VerbForm=Fin 为准（tag 的 VB 混杂不定式/虚拟式）；
        # 排除 AUX / 情态动词（must/had）：它们不是主干谓语，作「最后限定动词」会把
        # 并列从句的谓语锚到情态词上（`and they / must defend` 被拆开）。
        verbs = [
            t for t in toks
            if not t.is_space and t.pos_ == "VERB" and _morph_fin(t)
        ]

        # (1) ROOT 主干锚点：模型判对的 ROOT 不能只在「前面有句读」时才当主干（G4/G6 盲区）。
        #     锚点取「主句（含并列分句）的起点」，不是谓语本身 —— 否则 `yet it imposes`
        #     会断在 it 与谓语之间、`second, supply ...` 会把 `second,` 留在行尾（G8 副作用）。
        #     · 跳过前置从句（advcl/ccomp/xcomp/csubj/acl/relcl/conj/parataxis/appos）；
        #     · 并列分句的連词（yet/but/and）与前置状语（second/In 1990）属于主句起点，取最左；
        #     · 起点为句首（主语或前导成分在句首）时：
        #         a) 主语前有句读 → 取句读后的词（G2 的 decided）；
        #         b) 主语在句首且是长主语（≥4 词 / 名词块 ≥4 词）→ 取谓语前助动词链起点
        #            （G7：The rapid adoption ... / has reshaped ...），短句不设锚点避免过切。
        #     · 倒装（aux < nsubj < root，G5 / Seldom had the committee seen）→ 再锚在实义谓语，
        #       否则最小词数窗口会把 "Seldom" 隔离成 1 词碎片。
        root = sent.root
        # S16：ROOT 被 sm 判成名词（`Ye ... attend ...`）时，把找回的主句谓语直接升为
        # 主干锚点 —— 不再依赖「谓语恰好紧跟逗号」这种偶然条件（旧实现靠
        # `cut is not None and _is_clause_verb` 碰巧把 attend 立成 trunk）。
        mp = _find_main_predicate(sent)
        if mp is not None and (root is None or mp.i != root.i):
            out.add(mp.idx)
        if root is not None and _is_clause_verb(root):
            skip_deps = {
                "advcl", "ccomp", "xcomp", "csubj", "acl", "relcl", "conj", "parataxis", "appos",
            }
            starts = [root.idx]
            for ch in root.children:
                if ch.idx >= root.idx or ch.is_punct:
                    continue
                if ch.dep_.split(":")[0] in skip_deps:
                    continue
                starts.append(_block_start(ch))
            clause_start = min(starts)
            if clause_start <= sent_start:
                prev_punct = None
                for t in toks:
                    if t.idx >= root.idx:
                        break
                    if t.is_punct:
                        prev_punct = t
                if prev_punct is not None:
                    after = [t for t in toks if t.idx > prev_punct.idx]
                    if after:
                        clause_start = after[0].idx
            root_finite = _is_finite(root)
            if clause_start > sent_start and root_finite:
                out.add(clause_start)
            # 长主语（≥4 词）在谓语起点补主干锚点：
            #   · 主语在句首（clause_start == sent_start）→ G7 `... / has reshaped ...`；
            #   · 根谓语被 sm 误判成非限定（VBN/VB 且无助动词，`lost its focus`）→
            #     只在谓语起点锚 L0，不额外切主语（避免 `the department` 被单独切出）。
            # 有限根谓语且主语前有句读时不加（否则与金标意群冲突，S14 实证）。
            subj = next(
                (ch for ch in root.children if ch.dep_ in {"nsubj", "nsubjpass", "expl"}),
                None,
            )
            if subj is not None:
                subj_words = max(
                    nc_len.get(subj.i, 0),
                    sum(1 for t in subj.subtree if not t.is_space),
                )
                # 谓语后紧跟从句（concluded that / announced that / decided to）时，
                # 紧邻的从句起点本身已是强语义锚点；再在谓语处立硬锚点会与之相距
                # 不足 min 词互相吞并（`concluded` 1 词行吞掉 `that ...` 从句边界）。
                close_comp = any(
                    ch.idx > root.idx
                    and ch.dep_.split(":")[0] in {"ccomp", "xcomp", "advcl", "csubj", "csubjpass"}
                    and sum(
                        1
                        for t in toks
                        if not t.is_space and root.idx < t.idx < _block_start(ch)
                    )
                    <= 1
                    for ch in root.children
                )
                need_vp = (
                    subj_words >= 4
                    and (clause_start <= sent_start or not root_finite)
                    and not close_comp
                )
                if need_vp:
                    # 谓语起点：助动词链起点；同时把主语之后、谓语之前的
                    # 前置副词（still / not / never / slowly）纳入谓语侧，避免
                    # `since then still / carries ...` 把副词留在上一行（S14 B7）。
                    pre = [
                        ch.idx for ch in root.children
                        if ch.idx < root.idx and (
                            ch.dep_ in FINITE_AUX_DEPS
                            or (
                                ch.dep_ in {"neg", "advmod"}
                                and ch.pos_ in {"ADV", "PART"}
                                and ch.i > subj.i
                            )
                        )
                    ]
                    vp_start = min(pre) if pre else root.idx
                    if vp_start > sent_start:
                        out.add(vp_start)
        if not verbs:
            continue
        if sum(1 for t in toks if t.dep_ in ("relcl", "acl", "advcl", "mark")) < 2:
            continue
        # S16：ROOT 已经是限定谓语时不再启用「最后一个限定动词」兜底 —— 那不是 ROOT 误判，
        # 只是从句谓语恰好排在句尾（`of which the summits overhang` 的 overhang 被升成
        # 主干 L0，定语从句被打回主句层）。
        if root is not None and _is_clause_verb(root):
            continue
        last = verbs[-1]
        is_clause_verb = False
        for ch in last.children:
            if ch.dep_ not in ("nsubj", "nsubjpass", "mark", "advmod"):
                continue
            # S19：关系词/从属连词判定改走 spaCy 信号，取代 _RELATIVE_WORDS /
            # _SUBORDINATING_WORDS 词表 —— 词表对上下文不敏感（`as` 既可以是
            # 介词也可以是从属连词），而信号不会错：
            #   · dep=mark —— 从属连词领起状语/补语从句（because/although/if/as…）；
            #   · tag WDT/WP/WP$ —— 关系/疑问代词（which/who/whom/whose/that）；
            #   · tag WRB —— wh- 副词（where/when/why/how）。
            if ch.dep_ == "mark" or ch.tag_ in RELATIVE_TAGS or ch.tag_ == "WRB":
                is_clause_verb = True
                break
        if not is_clause_verb and not (root is not None and last.i == root.i):
            out.add(last.idx)
    return out


def _assign_structure(cands: List["Candidate"], text_len: int) -> None:
    """给候选补 span / kind / strength。

    span = [offset, 下一个「层级严格回落或主干锚点」的强候选 offset)，
    没有这样的后续候选时延伸到文本末尾。兜底锚点（strength<2，如谓词自身起点、
    名词块起点）不截断成分，否则 `who` 的 span 会被紧随其后的 `led` 切成 1 个词。
    它描述该候选领起的完整成分区间，供插件侧判断成分完整性与跨成分断行。
    """
    for i, c in enumerate(cands):
        kind = _candidate_kind(c.dep, c.root)
        c.with_structure([c.offset, text_len], kind, _candidate_strength(kind, c.hard))
        for j in range(i + 1, len(cands)):
            nxt = cands[j]
            if nxt.strength < 2 and not nxt.root:
                continue
            if nxt.root or nxt.level < c.level:
                c.span = [c.offset, nxt.offset]
                break


# 构成「真实成分」的依存关系集合：用于取真 subtree 区间与其词数。
CONSTITUENT_DEPS = set(INDENT_DEPS) | set(CLAUSE_DEPS) | set(COORD_DEPS) | {"prep", "agent"}


def _assign_v3(cands: List["Candidate"], doc, text: str, cfg: dict) -> None:
    """v3：用 spaCy 完整依存树给候选补 score / constituent / spanWords / levelRole。

    判别分由 2026-12-31 金标特征分析校准（170 候选 / 61 正例，AUC 0.868）：
    成分类型 + 真成分词数 + 依存距离 + 标点 + 词形态，全部来自模型输出，
    不含任何词数窗口项。levelRole 区分「能改变层级的从句/主干」与
    「必须继承上一行层级的 pp / coord / punct / plain」，杜绝版式断点污染阶梯。
    """
    W = cfg["score"]
    idx_to_tok = {t.idx: t for t in doc}
    # 与离线特征分析同口径：以 offset 为 subtree 起点的最外层成分长度（按 doc 顺序取最后一个）
    subclen: dict[int, int] = {}
    subspans: dict[int, List[int]] = {}
    substarts: set[int] = set()
    for q in doc:
        if q.dep_ in CONSTITUENT_DEPS:
            st = list(q.subtree)
            s = min(x.idx for x in st)
            subclen[s] = len(st)
            subspans[s] = [s, max(x.idx + len(x.text) for x in st)]
            substarts.add(s)

    for c in cands:
        tok = idx_to_tok.get(c.offset)
        if tok is None:
            c.with_v3(0.0, [c.offset, c.offset], 0, "inherit")
            continue
        kind = _candidate_kind(c.dep, c.root)
        sig = tok
        forced_role = None
        # 助动词/并列连词起首的从句：真正领起成分的是从句谓词（was released 的 released、
        # and she left 的 left），用它的 subtree 与依存关系打分与定角色，否则子成分长度
        # 只有 1 个词、分数会被系统性低估（S14）。
        if tok.dep_ in FINITE_AUX_DEPS and kind == "clause":
            sig = _clause_head(tok)
        else:
            # 并列分句的协调连词可能是 dep=cc（kind coord）或句读后被记成 punct
            # （`, and they must defend ...`）：两者都按并列分句锚点升级为 clause。
            target = _coord_clause_target(tok)
            if target is not None and tok.pos_ == "CCONJ":
                kind = "clause"
                forced_role = "clause"
                sig = target
        st = list(sig.subtree)
        start_char = min(c.offset, min(x.idx for x in st)) if st else c.offset
        end_char = max((x.idx + len(x.text) for x in st), default=c.offset)
        # 真成分区间取「以该 offset 为起点的最大成分子树」；关系代词自身的
        # subtree 只有一个词，用它表达从句会严重低估成分长度。
        constituent = subspans.get(c.offset, [start_char, end_char])
        span_words = subclen.get(c.offset)
        if span_words is None:
            span_words = len([x for x in doc if start_char <= x.idx < end_char and not x.is_space])
        sub_len = span_words
        dep_for_weight = _effective_dep(sig) if sig is not tok else tok.dep_
        depdist = abs(sig.i - sig.head.i)
        finite_in = min(3, sum(1 for x in st if _morph_fin(x)))
        afterpunct = _cut_punct_before(text, c.offset) is not None
        is_substart = c.offset in substarts

        s = W["kind"].get(kind, 0.15)
        s += W["dep"].get(dep_for_weight, 0) + W["tag"].get(tok.tag_, 0)
        if sub_len >= 6:
            s += W["subHi"]
        elif sub_len >= 3:
            s += W["subMid"]
        elif sub_len == 0:
            s += W["subZero"]
        if 2 <= depdist <= 10:
            s += W["depDist"]
        if finite_in > 0 and kind in ("plain", "chunk"):
            s += W["finiteIn"]
        if afterpunct:
            s += W["punct"]
        if is_substart:
            s += W["subtree"]
        score = max(0.0, min(1.0, s))

        if forced_role is not None:
            role = forced_role
        elif c.root or kind == "trunk":
            role = "trunk"
        elif kind == "clause":
            role = "clause"
        elif tok.tag_ in RELATIVE_TAGS or tok.tag_ == "WRB":
            # 逗号后关系代词/关系副词领起的是真实从句，但句读分支会把它记成
            # dep='punct' / kind='punct'（例：`..., which the local fishermen
            # had reported`）。若按 inherit 处理，这类从句会被当成版式补断、
            # 层级不抬升（金标 L2 变 L1）。
            # S19：判定改走 wh- 形态标签（tag 信号），_RELATIVE_WORDS 词表移除 ——
            # 词表连 `how the trick works` 里的 how 也算关系词，形态不会错。
            role = "clause"
        else:
            role = "inherit"
        c.with_v3(round(score, 4), constituent, span_words, role)


def _cut_punct_before(text: str, start: int) -> Optional[str]:
    """start 之前（跳过空白）的句读标点字符；不是句读边界时返回 None。

    返回具体字符而非布尔，是因为不同标点强度不同：
    `; : — –` 是硬断点，`,` 只在后接关系代词时才算硬断点。
    """
    i = start - 1
    while i >= 0 and text[i] in " \t\r\n":
        i -= 1
    if i < 0 or text[i] not in CUT_PUNCT:
        return None
    return text[i]


def _after_cut_punct(text: str, start: int) -> bool:
    """start 之前（跳过空白）是否是句读标点（保留旧接口，供诊断/兼容使用）。"""
    return _cut_punct_before(text, start) is not None


# ── S18：行尾合法性（leftBad）的依存化判据 ─────────────────────────────────
# 这些依存角色的 token 只出现在成分**起首**（限定词领起 NP、mark 领起从句、
# aux 领起 VP、cc 领起并列项），留在行尾即意味着成分被劈开。
# 注意 **不含 prt**：小品词跟在动词后面（`went down` / `going up` / `lived in`），
# 动词+附着词收尾是 S17 明确要的黏合，判行尾非法会拆开短语动词。
# 取代客户端 NO_LINE_END_WORDS 词表（按词形做上下文无关判断，`but` 在
# `, but it falls` 里明明该领起新行、`in` 在 `lived in` 里明明该收尾）。
_LINE_LEAD_DEPS = {"det", "poss", "mark", "aux", "auxpass", "cc", "preconj", "case", "expl"}


def _left_word_token(doc, offset: int):
    """offset 左侧最近的真实词 token（跳过标点与空白）。"""
    prev = None
    for t in doc:
        if t.idx >= offset:
            break
        if not t.is_space and not t.is_punct:
            prev = t
    return prev


def _left_bad(tok) -> bool:
    """tok 留在上一行行尾是否非法（= 它必须领起自己的成分）。

    依存判据：
      · _LINE_LEAD_DEPS —— 只出现在成分起首的功能角色；
      · 带补语的介词 —— prep 与它的宾语不可拆；**悬空介词可以收尾**（`lived in`，
        S17：它属于前面的谓词，黏合后收尾恰恰是正确切法）；
      · 关系代词 —— 领起 relcl 的主语/宾语（who/which/that），不可与从句谓语分行；
      · ROOT 位上的系动词（`... is / happy`）。
    """
    if tok is None:
        return False
    if tok.dep_ in _LINE_LEAD_DEPS:
        return True
    if tok.dep_ in {"prep", "agent"} and _prep_has_complement(tok):
        return True
    # 关系代词必须领起它的从句（they/that/who/which 作 relcl 主语或宾语）。
    # 只限代词性主语：完整 NP 主语（`the wealthy and the poor listen`）
    # 在连词处断行是正常意群边界，不能因 head 是 relcl 就禁止收尾。
    if (
        tok.head.dep_ == "relcl"
        and tok.dep_ in {"nsubj", "nsubjpass", "dobj", "iobj", "dative", "attr"}
        and tok.pos_ not in {"NOUN", "ADJ", "PROPN", "VERB", "AUX", "NUM"}
    ):
        return True
    if tok.dep_ == "ROOT" and tok.pos_ == "AUX":
        return True
    return False


def _prep_has_complement(tok) -> bool:
    """介词是否（依存或表层）支配补语 —— 决定它是不是成分起首。

    依存判据：有 pobj/agent/pcomp 子节点；
    表层判据：紧跟 DET/ADJ/NOUN/PROPN/PRON/NUM，或紧跟一个带补语的介词
    （`out of` / `up to` / `along with` 这类介词组）。
    表层判据是必须的：sm 偶尔把 NP 挂错位置（金标 B2 的 `during`：pobj 被挂到
    后面的 before 上，during 反而变成无补语的 prep）—— 这类句子介词后面
    明明跟着自己的 NP，按依存判据会被误当成悬空介词。
    只有后面跟着连词/标点/从句引导词（`lived in and ...` / `looking at?`）
    的介词才是真正的悬空介词 —— 它是前面谓词的收尾成分。
    """
    if any(ch.dep_ in {"pobj", "agent", "pcomp"} for ch in tok.children):
        return True
    doc = tok.doc
    nxt = doc[tok.i + 1] if tok.i + 1 < len(doc) else None
    if nxt is None or nxt.is_space or nxt.is_punct:
        return False
    if nxt.pos_ in {"DET", "ADJ", "NOUN", "PROPN", "PRON", "NUM"}:
        return True
    if nxt.pos_ == "ADP":
        return any(ch.dep_ in {"pobj", "agent", "pcomp"} for ch in nxt.children)
    return False


def _noun_atoms(doc, text: str) -> List["Atom"]:
    """抽出「禁止内部断行」的原子名词块（字符区间）。

    判据用**依存关系而不是 doc.noun_chunks**：实测 en_core_web_sm 的 noun_chunks
    不包含介词短语，`the promises of youth` 会被切成 `the promises` / `youth` 两块，
    `Prince of Abyssinia` 切成 `Prince` / `Abyssinia`，同位语头衔照样被劈开。
    因此改为「以 of 的支配名词为中心、取其整棵子树」：
        of(pobj=youth) ← prep ← promises  →  subtree(promises) = the promises of youth
    S19 实测记录：曾把判据泛化到任意 prep（with/from/in…）+ pobj，双端口对照显示
    with/from 类 PP 与 of 短语不同 —— `shook spices / from the rocks`、
    `a communication / with the rest` 这类边界本身是合法意群交界，泛化后全部被
    原子块吞掉，测试.md over6 4→5、26年真题 over6 12→15、AUC −0.0007，且被迫
    主谓分家（`every blast / shook spices from the rocks`）。`of` 短语是名词性
    所属/部分结构（整体不可拆），其他介词引入的是可独立成行的修饰语 —— 这条
    界线有实证支撑，保留 of-only 不是隐藏硬编码而是被验证过的取舍。
    只保护 ≤ ATOM_MAX_CHARS 的块，且块内不得含硬标点（硬标点优先级更高）。
    """
    spans: List[tuple[int, int]] = []
    for tok in doc:
        if tok.dep_ != "prep" or tok.text.lower() != "of":
            continue
        head = tok.head
        if head.pos_ not in {"NOUN", "PROPN"}:
            continue
        subtree = list(head.subtree)
        start = min(t.idx for t in subtree)
        end = max(t.idx + len(t.text) for t in subtree)
        while start < end and text[start] in " \t\r\n":
            start += 1
        while end > start and text[end - 1] in " \t\r\n":
            end -= 1
        if end <= start or end - start > ATOM_MAX_CHARS:
            continue
        if len(subtree) < 3:
            continue
        # 块内出现硬标点时不保护：硬标点断行优先级高于名词块完整性
        if any(ch in HARD_PUNCT for ch in text[start:end]):
            continue
        spans.append((start, end))

    # S14：把 spaCy 另外三类「成分内不可断」的信号并入原子块：
    #   1) doc.ents      —— 命名实体（New York Times / the European Commission / April 1990）；
    #   2) 固定多词功能短语 —— because of / according to / such as / in order to ...；
    #   3) doc.noun_chunks —— 限定词+形容词+中心名词（≤5 词），保护基础 NP 不被拆开。
    # 规则：块内不得含硬标点，长度有上限；块首仍可断（_inside_atom 只判严格内部）。
    for ent in doc.ents:
        start, end = ent.start_char, ent.end_char
        if end - start <= 0 or end - start > 60:
            continue
        if sum(1 for t in ent if not t.is_space) < 2:
            continue
        if any(ch in HARD_PUNCT for ch in text[start:end]):
            continue
        spans.append((start, end))

    toks = [t for t in doc if not t.is_space]
    lowered = [t.text.lower() for t in toks]
    for pattern in FIXED_PHRASES:
        n = len(pattern)
        for i in range(0, len(toks) - n + 1):
            if tuple(lowered[i : i + n]) == pattern:
                start = toks[i].idx
                end = toks[i + n - 1].idx + len(toks[i + n - 1].text)
                if end - start <= 40:
                    spans.append((start, end))

    for chunk in doc.noun_chunks:
        n = sum(1 for t in chunk if not t.is_space)
        start, end = chunk.start_char, chunk.end_char
        if n < 2 or n > 5 or end - start > 40:
            continue
        if any(ch in HARD_PUNCT for ch in text[start:end]):
            continue
        spans.append((start, end))

    # S17：动词 + 悬空附着词（stranded adposition）是「谓词完成体」，不可拆：
    #   · 悬空介词 —— prep/agent 挂在谓词上且**没有补语**（无 pobj/agent/pcomp 子节点）：
    #     省略引导词的关系从句尾巴 `the environment these animals lived in`、
    #     简化定语从句 `the data compiled from ...`。这个介词是前面小句的收尾成分，
    #     永远不是任何成分的起首 —— 在它前面断行会把谓语和补足语劈开。
    #   · 动词小品词 prt —— 短语动词 `went up / put down / go on` 的粒子；
    #     与动词构成一个词汇单位（LV 依存），同样不可拆。
    # 两者都并入原子块：服务端候选与客户端版式兜底（只从授权候选里选）就都碰不到它们的内部。
    # 安全阀：跨度 ≤ 24 字符、块内无硬标点、至少 2 个 token（避免把 `is` + 远处的误挂词黏住）。
    for tok in doc:
        if tok.is_space or tok.is_punct:
            continue
        is_prt = tok.dep_ == "prt"
        is_stranded = (
            tok.dep_ in {"prep", "agent"}
            and tok.head.pos_ in {"VERB", "AUX"}
            and not _prep_has_complement(tok)
        )
        if not (is_prt or is_stranded):
            continue
        head = tok.head
        if head == tok or head.is_space or head.is_punct:
            continue
        start = head.idx
        end = tok.idx + len(tok.text)
        while start < end and text[start] in " \t\r\n":
            start += 1
        while end > start and text[end - 1] in " \t\r\n":
            end -= 1
        if end <= start or end - start > 24:
            continue
        span_doc = doc.char_span(start, end)
        if span_doc is None or sum(1 for t in span_doc if not t.is_space and not t.is_punct) < 2:
            continue
        if any(ch in HARD_PUNCT for ch in text[start:end]):
            continue
        spans.append((start, end))

    spans.sort()
    merged: List[tuple[int, int]] = []
    for start, end in spans:
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return [Atom(start=start, end=end) for start, end in merged]


def _inside_atom(atoms: List["Atom"], offset: int) -> bool:
    """offset 是否严格落在某个原子名词块内部（落在块首是合法断点）。"""
    for atom in atoms:
        if atom.start < offset < atom.end:
            return True
    return False


def _effective_dep(tok) -> str:
    """把「dep + 动词 tag」归一化为等效依存标签。

    判据取「dep == 'dep'（spaCy 未给出任何语法角色）且该词是动词形态」：
    正常谓语一定会落到 ROOT / ccomp / advcl / conj / xcomp 等具体标签上，
    只有修饰性小句被漏标时才剩下空的 dep，因此把这类位置按 acl 处理是安全的。
    """
    dep = tok.dep_
    if dep == "dep" and tok.tag_ in PARTICIPIAL_TAGS:
        return "acl"
    return dep


def _indent_level(tok) -> int:
    """token 到主句谓语（或 ROOT）路径上的「从句层级」数量，封顶 MAX_LEVEL。

    S16 修正三处结构性偏差（均以 spaCy 输出为依据，不含词数/词表）：
      1. 嵌套从句必须逐层计数：`who expect [that age will perform ...]` 里 ccomp 在
         relcl 之内，是第 2 层。旧规则把路径上相邻的从句边合并计一层，使 ccomp 与
         relcl 同层（定语从句里的宾语从句退回 L1）。
      2. 引导词 `mark` 不单独计层（它与中心谓词同属一个从句），因此 mark 与 ccomp /
         advcl 相邻时仍正确，也不依赖「相邻合并」这种会误伤嵌套的写法。
      3. ROOT 不是谓词时（`ROOT=Ye`），以 _find_main_predicate 找回的主句谓语为第 0 层：
         走到它就停 —— 主句谓语 attend 及其子树回 L0，修饰主语的 relcl 为 L1。
    """
    mp = _main_pred_of(tok)
    cur = tok
    level = 0
    seen = 0
    while cur.head is not None and cur.head != cur and seen < 64:
        if mp is not None and cur.i == mp.i:
            break
        dep = _effective_dep(cur).split(":")[0]
        if dep in CLAUSE_LEVEL_DEPS:
            level += 1
        cur = cur.head
        seen += 1
    return max(0, min(level, MAX_LEVEL))


def _block_start(tok) -> int:
    """该 token 作为成分起首位置（子树最小 token 的字符偏移）。"""
    return min(t.idx for t in tok.subtree)


def extract_candidates(text: str, cfg: Optional[dict] = None) -> tuple[List[Candidate], int, List[Atom], List[List[int]], dict]:
    cfg = cfg or CONFIG
    doc = nlp(text)
    out: List[Candidate] = []
    seen_offsets: set[int] = set()

    candidate_deps = (INDENT_DEPS | {"mark", "cc", "conj", "prep", "agent"}) - NON_CANDIDATE_DEPS
    idx_to_text = {t.idx: t.text for t in doc}

    atoms = _noun_atoms(doc, text)
    spines = _spine_verbs(doc)
    comp_markers, comp_inner = _comparative_clauses(doc)

    for tok in doc:
        if tok.is_space or tok.is_punct:
            continue
        # 比较从句内部的 acl 谓语不再单独建候选（than 处已建 clause 锚点）
        if tok.idx in comp_inner:
            continue
        # 候选目标：可作为语法成分起首的位置
        dep_label = _effective_dep(tok)
        is_syntax = dep_label in candidate_deps
        cut = _cut_punct_before(text, tok.idx)
        is_punct_edge = cut is not None
        # 注意：这里不做提前过滤。谓词/PP 两类兜底锚点必须能处理 dep 不在白名单里的词
        # （助动词 dep=aux、副词化量词等），过滤统一放到锚点之后。

        # 句读边界：断点落在该 token 自身起点（前一个 token 以 , ; : — 收尾），
        # 不能沿用 _block_start（子树最小可能是更早的、不在标点后的位置）。
        if is_punct_edge:
            # 硬标点（; : — –）+ 逗号后关系代词 → 硬断点，插件侧不得合并。
            hard = cut in HARD_PUNCT or (cut == "," and tok.tag_ in RELATIVE_TAGS)
            # 主干锚点：整句核心谓语必须自己领起一行，且层级拉回 0。
            # 判据不能用 dep_ == 'ROOT' —— 实测 en_core_web_sm 在古英语长句上会把 ROOT
            # 判给名词（段 1：ROOT='Ye'，真正的谓语 attend 被标成供给侧 conj）。
            # 用 morph 的 VerbForm=Fin 判定限定谓语；分词/动名词不拉回主干。
            is_root = tok.dep_ == "ROOT" or (
                cut is not None and _is_clause_verb(tok)
            ) or tok.idx in spines
            if is_root:
                hard = True
            # 句读后起首的分句（`, having reviewed ...` / `, was released`）：
            # 不能一律记成 punct/inherit —— 它领起的是真实从句（S14 G2/G5）。
            clause_dep, clause_head = (None, None) if is_root else _clause_anchor_info(tok)
            if clause_dep is not None:
                cand_dep = clause_dep
                cand_level = _indent_level(clause_head if clause_head is not None else tok)
            elif is_root:
                cand_dep = "root"
                cand_level = 0
            else:
                cand_dep = "punct"
                cand_level = _indent_level(tok)
            pstart = tok.idx
            if pstart > 0 and pstart not in seen_offsets:
                seen_offsets.add(pstart)
                out.append(
                    Candidate(
                        offset=pstart,
                        level=cand_level,
                        dep=cand_dep,
                        token=tok.text,
                        hard=hard,
                        root=is_root,
                    )
                )
        # 比较结构 than 从句锚点：than 处本身是语义边界（S14）。
        if tok.idx in comp_markers and tok.idx not in seen_offsets:
            _verb, lv = comp_markers[tok.idx]
            seen_offsets.add(tok.idx)
            out.append(
                Candidate(
                    offset=tok.idx,
                    level=lv,
                    dep="advcl",
                    token=tok.text,
                    hard=False,
                    root=False,
                )
            )
        # 兜底锚点一：限定谓词自身起点（plain，评分最差）。
        # 谓词的 idx 常常不等于其子树起点（`in whose dominions ... begins` 的子树起点是 in），
        # 且助动词（`had` dep=aux）会被下面的 dep 白名单过滤掉。若不单独放行，
        # 「原子块 + 硬断点」把窗口夹空后就没有任何授权断点，实测出现 10-14 词长行。
        # 放在句读分支之后：句读断点已经占位时不会覆盖它的 hard/root 语义。
        is_spine = tok.idx in spines
        # S19：tag 白名单换成 morph —— VerbForm=Fin 才是限定谓语；
        # VB 词形区分不了祈使与不定式（to fill / could examine 的 fill/examine
        # 都是 VB），morph=Inf 的非限定动词不再立 plain 候选。
        is_verb_anchor = tok.pos_ in {"VERB", "AUX"} and _morph_fin(tok)
        if (
            (is_spine or is_verb_anchor)
            and tok.idx > 0
            and tok.idx not in seen_offsets
            and not _inside_atom(atoms, tok.idx)
        ):
            # v2：模型漏判 ROOT 的中心嵌套长句，由 spine 把主句谓语升级为 trunk 锚点。
            # 这样 `published her findings.` 才会从 L2/L3 从句尾巴里跳回主干 L0。
            # S14：从句的限定助动词（was released 的 was / has reshaped 的 has）是
            # 该从句的句法起点，按从句谓词的 dep 与层级立项（clause 语义断点）。
            seen_offsets.add(tok.idx)
            if is_spine:
                anchor_dep = "root"
                anchor_level = 0
            else:
                anchor_dep = "plain"
                anchor_level = _indent_level(tok)
                if tok.dep_ in FINITE_AUX_DEPS:
                    cdep, chead = _clause_anchor_info(tok)
                    if cdep is not None and chead is not None:
                        cstart = _block_start(chead)
                        # 只有从句本身还没有起点候选（句首从句 / 被否词前置到 offset 0，
                        # 如 G5 的 Not until ... was released）时，助动词才代表该从句起点；
                        # 否则（until the board could examine，直到 until 已有候选）
                        # 再在 could 处立项会吞掉内部并列候选、制造行尾裸连词。
                        if cstart == 0 or cstart not in seen_offsets:
                            anchor_dep = cdep
                            anchor_level = _indent_level(chead)
            out.append(
                Candidate(
                    offset=tok.idx,
                    level=anchor_level,
                    dep=anchor_dep,
                    token=tok.text,
                    hard=is_spine,
                    root=is_spine,
                )
            )

        # 兜底锚点二：修饰谓词的介词短语自身起点（`raised about thirty paces / above the ...`）。
        # 该 PP 的子树最小 token 会被 advmod 量词拉到短语最前（above 的子树起点是 about），
        # 于是 `above` 这个真正的短语边界反而没有候选；只放行 head 是谓词的 PP，
        # 避免把 `the surface / of the lake` 这类名词内部 PP 也开成断点。
        # S17：介词必须**支配补语**（pobj/agent/pcomp）才是成分起首 —— PP 的第一个词是介词
        # 本身，断在这里是「新成分起一行」。没有补语的悬空介词（`lived in` / `go out`）
        # 是前面谓词的收尾成分，在它前面断行会把谓语和补足语劈开，不予立项。
        if (
            tok.dep_ == "prep"
            and tok.head.pos_ in {"VERB", "AUX"}
            and _prep_has_complement(tok)
            and tok.idx > 0
            and tok.idx != _block_start(tok)
            and tok.idx not in seen_offsets
            and not _inside_atom(atoms, tok.idx)
        ):
            seen_offsets.add(tok.idx)
            out.append(
                Candidate(
                    offset=tok.idx,
                    level=_indent_level(tok),
                    dep="prep",
                    token=tok.text,
                    hard=False,
                    root=False,
                )
            )

        if not is_syntax:
            continue

        start = _block_start(tok)

        # 去掉块起始处的空格，让 offset 落在真实字符上
        while start < len(text) and text[start] in (" ", "\t", "\n"):
            start += 1
        # 原子名词块保护：`Prince of Abyssinia` / `the father of waters` 不能从内部断开，
        # 否则同位语头衔会被劈成两半（实测段 1：`to the history of Rasselas, Prince / of Abyssinia.`）。
        if (
            start > 0
            and start < len(text)
            and start not in seen_offsets
            and not _inside_atom(atoms, start)
            # S17：无补语的悬空介词不是成分起首（子树只有它自己），不立项。
            and not (
                tok.dep_ in {"prep", "agent"}
                and not _prep_has_complement(tok)
            )
        ):
            rel_head = _prep_rel_clause(tok)
            if rel_head is not None:
                level = _indent_level(rel_head)
                dep_use = _effective_dep(rel_head).split(":")[0]
            else:
                level = _indent_level(tok)
                dep_use = tok.dep_
            seen_offsets.add(start)
            out.append(
                Candidate(
                    offset=start,
                    level=level,
                    dep=dep_use,
                    # 块起首词 = offset 处的真实 token（通常是 that/which/after/in 等引导词），
                    # 而不是被引导的谓词，便于前端断言按「断点起首词」核对
                    token=idx_to_text.get(start, tok.text),
                )
            )

    # 兜底锚点三：名词块（NP）起点，dep 记作 chunk（前端按 plain 最劣后计分）。
    # 谓词后接的长宾语常常没有可断的句法成分起点：
    # `pours down the streams of plenty` 里 streams 是 pobj、不在候选白名单内，
    # 于是 8 词只能整行放下或从主语后硬劈开。放行 NP 起点后可断成
    # `whose bounty pours down` / `the streams of plenty,`。
    # 必须遍历 doc.noun_chunks 本身：带限定词的块起点是 DET，逐 token 判断会漏掉。
    chunk_pos = {t.idx: i for i, t in enumerate([t for t in doc if not t.is_space])}
    chunk_toks = [t for t in doc if not t.is_space]
    for chunk in doc.noun_chunks:
        if len(chunk) < 2 or chunk.root.pos_ not in {"NOUN", "PROPN", "PRON"}:
            continue
        prev_idx = chunk_pos.get(chunk.start_char)
        prev_tok = chunk_toks[prev_idx - 1] if prev_idx is not None and prev_idx > 0 else None
        # 谓语动词的直接宾语 / 表语 / 宾语补足语不从中间断：`begins / his course—` 这种
        # 动词与宾语分行的排版会破坏意群（实测段 2 断成 `the father of waters begins` / `his course—`）。
        # （S16 试过把它放开并按 np 权重评分，结果抢掉金标里 `to analyse ...` 的不定式边界，
        #   回退；动宾边界只作为「无更好锚点」时的兜底，在 close_comp/窗口层面另行处理。）
        if (
            chunk.root.dep_ in {"dobj", "attr", "oprd", "dative", "nsubjpass", "csubjpass"}
            and prev_tok is not None
            and chunk.root.head == prev_tok
        ):
            continue
        # NP 起点只在前一词是实词时成立：前一词若是 whom / which / was / of 这类功能词，
        # 断在这里会让上一行以裸功能词收束（实测 `and as those on whom` / `... cavities, in which`）。
        # 例外：并列从属连词 `and that`（CCONJ + SCONJ）是复合引导词，断在 that 之后
        # 不是裸尾（`and that / the deficiencies of the present day / will be supplied...`）。
        if prev_tok is not None and prev_tok.pos_ not in {"NOUN", "PROPN", "VERB", "ADJ", "ADV", "NUM"}:
            compound_lead = False
            if prev_tok.text.lower() == "that" and prev_idx is not None and prev_idx >= 2:
                before = chunk_toks[prev_idx - 2]
                compound_lead = before.pos_ == "CCONJ"
            if not compound_lead:
                continue
        cstart = chunk.start_char
        while cstart < len(text) and text[cstart] in (" ", "\t", "\n"):
            cstart += 1
        if (
            cstart <= 0
            or cstart >= len(text)
            or cstart in seen_offsets
            or _inside_atom(atoms, cstart)
        ):
            continue
        seen_offsets.add(cstart)
        out.append(
            Candidate(
                offset=cstart,
                level=_indent_level(chunk.root),
                dep="chunk",
                token=text[cstart : cstart + 1],
                hard=False,
                root=False,
            )
        )

    # 断点不得把助动词 / 情态动词 / 不定式 to 与它的主动词劈开：
    # 子树最小 token 常常是主动词（`... age will be taught` 里 be/taught 的块起点落在 be 之后），
    # 直接当断点会让上一行以 `will` / `should` / `to` 收束（实测 28 处裸功能词行尾）。
    # 处理方式是把断点左移到助动词链的起点：`... age` / `will be taught ...`，
    # 助动词领起新行，动词短语保持完整。硬断点（标点后）不参与移动。
    toks = [t for t in doc if not t.is_space]
    pos_of = {t.idx: i for i, t in enumerate(toks)}

    def _aux_like(t) -> bool:
        return t.pos_ == "AUX" or t.tag_ in {"MD", "TO"} or t.pos_ == "PART"

    def _shift_off(off: int) -> int:
        i = pos_of.get(off)
        if i is None or i == 0:
            return off
        guard = 0
        while i > 0 and guard < 4 and _aux_like(toks[i - 1]):
            i -= 1
            guard += 1
        return toks[i].idx

    adjusted: List[Candidate] = []
    used: set[int] = set()
    for c in out:
        off = c.offset if (c.hard or c.root) else _shift_off(c.offset)
        if off in used:
            continue
        if off != c.offset and _inside_atom(atoms, off):
            continue
        used.add(off)
        adjusted.append(
            Candidate(
                offset=off,
                level=c.level,
                dep=c.dep,
                token=idx_to_text.get(off, c.token),
                hard=c.hard,
                root=c.root,
            )
        )
    out = adjusted

    out.sort(key=lambda c: c.offset)
    # v2：结构字段在 offset 左移、去重、排序全部完成后再算，保证 span 对齐最终候选序列。
    _assign_structure(out, len(text))
    # v3：真 subtree / 连续 score / levelRole 基于最终候选序列计算。
    _assign_v3(out, doc, text, cfg)
    # S18：每个候选的行尾合法性由依存判断（leftBad），客户端不再用词表猜。
    for c in out:
        c.leftBad = _left_bad(_left_word_token(doc, c.offset))
    sentences = [[s.start_char, s.end_char] for s in doc.sents]
    meta = {
        "contract": cfg.get("contract", "v3"),
        "configVersion": cfg.get("version", "v3.0"),
        "model": nlp.meta.get("name", "unknown"),
        "candidateCount": len(out),
        "sentenceCount": len(sentences),
        "scoreBaselineAuc": 0.868,
        # 让 /config 的阈值真正下达到客户端规划器（此前仅为纸面配置）
        "senseThreshold": cfg.get("senseThreshold", 0.45),
        "layoutTargetWords": cfg.get("layoutTargetWords", 6),
    }
    return out, len(sentences), atoms, sentences, meta


@app.get("/health")
def health():
    # spaCy 的 meta["name"] 是去语言前缀的短名（core_web_sm），
    # 这里拼回完整模型标识（en_core_web_sm），便于前端日志与排障对齐。
    lang = nlp.meta.get("lang", "en")
    short = nlp.meta.get("name", "unknown")
    full = short if short.startswith(f"{lang}_") else f"{lang}_{short}"
    return {
        "status": "ok",
        "service": "vstf-syntax",
        "model": full,
        "spacy_version": spacy.__version__,
        "maxLevel": MAX_LEVEL,
        "contract": CONFIG.get("contract", "v3"),
        "configVersion": CONFIG.get("version", "v3.0"),
        "senseThreshold": CONFIG.get("senseThreshold", 0.45),
        "layoutTargetWords": CONFIG.get("layoutTargetWords", 6),
    }


@app.post("/candidates", response_model=CandidatesResponse)
def candidates(req: CandidatesRequest):
    cfg = _config_from(req.overrides)
    text = req.text or ""
    if len(text) > MAX_TEXT_LEN:
        text = text[:MAX_TEXT_LEN]
    if not text.strip():
        return CandidatesResponse(candidates=[], sentenceCount=0, meta={
            "contract": cfg.get("contract", "v3"), "configVersion": cfg.get("version", "v3.0"),
        })
    cands, n, atoms, sentences, meta = extract_candidates(text, cfg)
    return CandidatesResponse(candidates=cands, sentenceCount=n, atoms=atoms,
                              sentences=sentences, meta=meta)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VSTF_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
