#!/usr/bin/env python3
"""
VSTF 句法候选服务（spaCy 依存分析）

职责边界（重要）：
  本服务只负责「给出语法边界候选点 + 该点的缩进层级」，
  不做词数窗口过滤、不做吸附合并、不做断行决策。
  窗口吸附/合并/兜底全部由插件侧 src/lib/vstf.ts 统一处理，
  以保证 RuleBreakProvider 与 HttpBreakProvider 的行为口径一致。

API:
  GET  /health      -> {status, model, spacy_version}
  POST /candidates  -> {candidates:[{offset, level, dep, token, hard, root}],
                        sentenceCount, atoms:[{start, end}]}
       请求体 {text: str}

层级语义（与 vstf.ts 的 VSTF_MAX_LEVEL=3 对齐）：
  level 0 = 主句（段首行）
  level N = 该成分沿依存路径嵌套了 N 层从属结构，封顶 3
  理论依据：真实语言中心递归不超过 3 层（中心递归实证研究），
  且 MDD（平均依存距离）>4 时已接近人类句法复杂度上限。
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


class CandidatesRequest(BaseModel):
    text: str = Field(default="", description="待分析的段落或句子文本")


class Candidate(BaseModel):
    offset: int       # 相对 text 的字符偏移（块起始位置）
    level: int        # 缩进层级 0..MAX_LEVEL
    dep: str          # spaCy 依存关系名（句读边界为 punct / root）
    token: str        # 该块起首词
    hard: bool = False  # 硬断点：插件侧不得用词数窗口把它合并掉
    root: bool = False  # 是否主句核心谓语（ROOT）锚点，层级回到主干（0）


class Atom(BaseModel):
    """原子名词块：区间 [start, end) 内部禁止断行。"""

    start: int
    end: int


class CandidatesResponse(BaseModel):
    candidates: List[Candidate]
    sentenceCount: int
    atoms: List[Atom] = Field(default_factory=list)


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

# 限定动词形态：用于「句读 + 谓词」的主干锚点判定。
# 不收 VBG/VBN —— 分词短语（`, built with greater magnificence`）是修饰成分，
# 按主干锚点处理会把修饰语错抬成主句。
CLAUSE_VERB_TAGS = {"VB", "VBD", "VBP", "VBZ"}

# 原子名词块长度上限（字符）：`Prince of Abyssinia`(19) / `the father of waters`(21) /
# `the promises of youth`(21) 这类「名词 + of + 名词」是完整名词短语，
# 在此阈值内禁止从内部断行；超过上限的长名词块不保护，否则会失去断行机会。
# 取 30 而非更大值是有意的：`the fourth son of the mighty Emperor`(36) 必须**不**被保护，
# 因为 `Rasselas was the fourth son / of the mighty Emperor` 是正确的意群边界。
ATOM_MAX_CHARS = 30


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


def _noun_atoms(doc, text: str) -> List["Atom"]:
    """抽出「禁止内部断行」的原子名词块（字符区间）。

    判据用**依存关系而不是 doc.noun_chunks**：实测 en_core_web_sm 的 noun_chunks
    不包含介词短语，`the promises of youth` 会被切成 `the promises` / `youth` 两块，
    `Prince of Abyssinia` 切成 `Prince` / `Abyssinia`，同位语头衔照样被劈开。
    因此改为「以 of 的支配名词为中心、取其整棵子树」：
        of(pobj=youth) ← prep ← promises  →  subtree(promises) = the promises of youth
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
    """token 到 ROOT 路径上「缩进型」依存边的数量，封顶 MAX_LEVEL。

    从句类边（CLAUSE_DEPS）在路径上连续出现时视为同一层，只计一次，
    避免引导词与其中心谓词被重复计数（mark->advcl、relcl->acl）。
    介词短语（prep）不合并，嵌套 PP 是真实的层级（of ... of ...）。
    """
    edges = []
    cur = tok
    seen = 0
    while cur.head is not None and cur.head != cur and seen < 64:
        edges.append(_effective_dep(cur))
        cur = cur.head
        seen += 1

    level = 0
    prev_clause = False
    for dep in edges:
        if dep in INDENT_DEPS or dep in CLAUSE_DEPS:
            is_clause = dep in CLAUSE_DEPS
            if is_clause and prev_clause:
                pass  # 同一从句层，合并
            else:
                level += 1
            prev_clause = is_clause
        else:
            prev_clause = False
    return max(0, min(level, MAX_LEVEL))


def _block_start(tok) -> int:
    """该 token 作为成分起首位置（子树最小 token 的字符偏移）。"""
    return min(t.idx for t in tok.subtree)


def extract_candidates(text: str) -> tuple[List[Candidate], int]:
    doc = nlp(text)
    out: List[Candidate] = []
    seen_offsets: set[int] = set()

    candidate_deps = (INDENT_DEPS | {"mark", "cc", "conj", "prep", "agent"}) - NON_CANDIDATE_DEPS
    idx_to_text = {t.idx: t.text for t in doc}

    atoms = _noun_atoms(doc, text)

    for tok in doc:
        if tok.is_space or tok.is_punct:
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
            # 改用「句读之后 + 限定动词形态」：`..., attend to the history` / `, supplied its...`
            # 这类位置就是主句谓词的落点，长难句的主干因此能被一眼看到。
            is_root = tok.dep_ == "ROOT" or (
                cut is not None and tok.tag_ in CLAUSE_VERB_TAGS
            )
            if is_root:
                hard = True
            pstart = tok.idx
            if pstart > 0 and pstart not in seen_offsets:
                seen_offsets.add(pstart)
                out.append(
                    Candidate(
                        offset=pstart,
                        level=0 if is_root else _indent_level(tok),
                        dep="root" if is_root else "punct",
                        token=tok.text,
                        hard=hard,
                        root=is_root,
                    )
                )
        # 兜底锚点一：限定谓词自身起点（plain，评分最差）。
        # 谓词的 idx 常常不等于其子树起点（`in whose dominions ... begins` 的子树起点是 in），
        # 且助动词（`had` dep=aux）会被下面的 dep 白名单过滤掉。若不单独放行，
        # 「原子块 + 硬断点」把窗口夹空后就没有任何授权断点，实测出现 10-14 词长行。
        # 放在句读分支之后：句读断点已经占位时不会覆盖它的 hard/root 语义。
        if (
            tok.pos_ in {"VERB", "AUX"}
            and tok.tag_ in CLAUSE_VERB_TAGS
            and tok.idx > 0
            and tok.idx not in seen_offsets
            and not _inside_atom(atoms, tok.idx)
        ):
            seen_offsets.add(tok.idx)
            out.append(
                Candidate(
                    offset=tok.idx,
                    level=_indent_level(tok),
                    dep="plain",
                    token=tok.text,
                    hard=False,
                    root=False,
                )
            )

        # 兜底锚点二：修饰谓词的介词短语自身起点（`raised about thirty paces / above the ...`）。
        # 该 PP 的子树最小 token 会被 advmod 量词拉到短语最前（above 的子树起点是 about），
        # 于是 `above` 这个真正的短语边界反而没有候选；只放行 head 是谓词的 PP，
        # 避免把 `the surface / of the lake` 这类名词内部 PP 也开成断点。
        if (
            tok.dep_ == "prep"
            and tok.head.pos_ in {"VERB", "AUX"}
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
        ):
            level = _indent_level(tok)
            seen_offsets.add(start)
            out.append(
                Candidate(
                    offset=start,
                    level=level,
                    dep=tok.dep_,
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
        # 仅当宾语性 NP 紧跟它的支配谓词时才算「劈开动词短语」；
        # 中间隔了状语（`and scatters over the world / the harvests of Egypt`）就是正常意群边界。
        if (
            chunk.root.dep_ in {"dobj", "attr", "oprd", "dative", "nsubjpass", "csubjpass"}
            and prev_tok is not None
            and chunk.root.head == prev_tok
        ):
            continue
        # NP 起点只在前一词是实词时成立：前一词若是 whom / which / was / of 这类功能词，
        # 断在这里会让上一行以裸功能词收束（实测 `and as those on whom` / `... cavities, in which`）。
        if prev_tok is not None and prev_tok.pos_ not in {"NOUN", "PROPN", "VERB", "ADJ", "ADV", "NUM"}:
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
    return out, len(list(doc.sents)), atoms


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
    }


@app.post("/candidates", response_model=CandidatesResponse)
def candidates(req: CandidatesRequest):
    text = req.text or ""
    if len(text) > MAX_TEXT_LEN:
        text = text[:MAX_TEXT_LEN]
    if not text.strip():
        return CandidatesResponse(candidates=[], sentenceCount=0)
    cands, n, atoms = extract_candidates(text)
    return CandidatesResponse(candidates=cands, sentenceCount=n, atoms=atoms)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VSTF_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
