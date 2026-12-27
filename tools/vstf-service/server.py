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
  POST /candidates  -> {candidates:[{offset, level, dep, token}], sentenceCount}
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
    "prep",       # 介词短语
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
app = FastAPI(title="VSTF Syntax Service", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class CandidatesRequest(BaseModel):
    text: str = Field(default="", description="待分析的段落或句子文本")


class Candidate(BaseModel):
    offset: int   # 相对 text 的字符偏移（块起始位置）
    level: int    # 缩进层级 0..MAX_LEVEL
    dep: str      # spaCy 依存关系名
    token: str    # 该块起首词


class CandidatesResponse(BaseModel):
    candidates: List[Candidate]
    sentenceCount: int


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
        edges.append(cur.dep_)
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

    candidate_deps = (INDENT_DEPS | {"mark", "cc", "conj"}) - NON_CANDIDATE_DEPS
    idx_to_text = {t.idx: t.text for t in doc}

    for tok in doc:
        if tok.is_space or tok.is_punct:
            continue
        # 候选目标：可作为语法成分起首的位置
        if tok.dep_ not in candidate_deps:
            continue

        start = _block_start(tok)
        if start <= 0:
            # 段首第一个块不需要断点
            continue

        # 去掉块起始处的空格，让 offset 落在真实字符上
        while start < len(text) and text[start] in (" ", "\t", "\n"):
            start += 1
        if start >= len(text) or start in seen_offsets:
            continue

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

    out.sort(key=lambda c: c.offset)
    return out, len(list(doc.sents))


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
    cands, n = extract_candidates(text)
    return CandidatesResponse(candidates=cands, sentenceCount=n)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("VSTF_PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
