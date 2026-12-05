from __future__ import annotations
"""切分层公共契约与文本工具（设计 §3/§4.9）。纯 dataclass/纯函数，无 Django 依赖。"""
import hashlib
import math
import uuid
from dataclasses import dataclass, field
from typing import Optional

from . import settings


def count_tokens(text: str) -> int:
    """中文 token 近似：len/CHARS_PER_TOKEN 向上取整，不引入 tiktoken。"""
    if not text:
        return 0
    return math.ceil(len(text) / settings.CHARS_PER_TOKEN)


def normalize_text(text: str) -> str:
    """切分前置归一化（继承参考工程吉林版）：换行/全角空格/NBSP。"""
    return (text.replace("\r\n", "\n").replace("\r", "\n")
                .replace("　", " ").replace("\xa0", " "))


def unit_budget(heading_path: str) -> int:
    """unit 正文动态预算 = EMBED_MAX_TOKENS − 前缀 − 余量16，下限 64（设计 §4.9）。"""
    return max(settings.EMBED_MAX_TOKENS - count_tokens(heading_path) - 16, 64)


def doc_offsets(blocks: list) -> list:
    """坐标基准（设计 §5）：文档重建文本 doc_text = "\\n".join(b.text)。
    返回 [(block, doc_offset)]，块的句子/表格偏移 + doc_offset 即文档级坐标。"""
    out, offset = [], 0
    for b in blocks:
        out.append((b, offset))
        offset += len(b.text) + 1
    return out


def embed_input(chunk) -> str:
    """embedding 输入富化（设计 §5）：heading_path 前缀只在 EMBED 阶段拼接，不落库——
    kb_chunk.text 始终是纯原文切片（原文还原不变量）。"""
    return f"{chunk.heading_path}\n{chunk.text}" if chunk.heading_path else chunk.text


def embed_key(chunk) -> str:
    """EMBED 增量 checkpoint 的对齐键（设计 §6.3，v1.4）：embedding 输入的
    sha256 指纹（前 16 hex ≈ 64 bit，文档级 chunk 数下碰撞概率可忽略）。
    seq 与 chunk_id 都不是稳定身份——seq 是游标（顺位对位在错位场景张冠李戴），
    chunk_id 每次重切重新生成（对齐会退化为全量重烧）；而切分确定性保证
    「同文本 → 同指纹」：续跑跳过已嵌 chunk，换策略重切指纹全变自动全量重烧
    （重烧是正确性兜底，宁可重烧不错位）。同文本重复 chunk 共享指纹与向量，
    语义正确（同输入同向量）。"""
    return hashlib.sha256(embed_input(chunk).encode("utf-8")).hexdigest()[:16]


def new_id() -> str:
    return str(uuid.uuid4())


@dataclass
class Block:
    type: str                      # heading | para | table | list
    text: str
    level: Optional[int] = None    # heading 层级；解析器直读或 HeadingDetector 推断
    page: int = 1
    font_size: Optional[float] = None  # PDF only


@dataclass
class Section:
    section_id: str
    parent_id: Optional[str]
    level: int
    heading_text: str
    heading_path: str
    seq: int
    token_count: int = 0


@dataclass
class UnitChunk:
    chunk_id: str
    seq: int                       # 文档内顺序（NEXT 推导源）
    section_id: str
    heading_path: str
    strategy: str                  # heading | heuristic | window | fixed | table
    text: str                      # 纯原文切片（原文还原不变量，分级口径见设计 §5）；
                                   #   富化（heading_path 前缀）仅在 embed_input() 拼接
    is_table: int = 0
    chunk_type: str = "text"       # 设计 §3.3：text|table|faq（实现），多模态预留枚举位
    metadata: dict = field(default_factory=dict)   # 设计 §3.4：custom_metadata 承载（faq 的 Q/A 等）
    char_start: int = 0
    char_end: int = 0
    page_from: int = 1
    page_to: int = 1
    tokens: list = field(default_factory=list)   # jieba，PERSIST 前填充


@dataclass
class Edge:
    relation_id: str
    src_chunk_id: str
    dst_kind: str = "external"     # chunk | external
    dst_chunk_id: str = ""
    dst_ref: str = ""
    relation_type: str = ""        # OVERLAP | REFERENCES
    payload: dict = field(default_factory=dict)
    confidence: float = 1.0


@dataclass
class SplitResult:
    sections: list                 # list[Section]
    chunks: list                   # list[UnitChunk]
    overlap_edges: list = field(default_factory=list)   # list[Edge]
    degraded: bool = False
    strategy_used: dict = field(default_factory=dict)
