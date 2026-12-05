from __future__ import annotations
"""切分策略（设计 §4）。纯函数：Block 序列 → SplitResult，不碰 DB/embedding。
v1.1：坐标统一文档级（doc_offsets 基准）；UnitChunk.text 一律纯原文（文档元信息只在
embed_input()，设计 §5）；表格块特判 strategy='table'（设计 §4.6）。"""
import re

from . import settings

from .blocks import (Block, Edge, Section, SplitResult, UnitChunk,
                            count_tokens, doc_offsets, new_id, normalize_text,
                            unit_budget)

SENT_SPLIT = re.compile(r"([。？！；!?])")
SUB_SPLIT = re.compile(r"([，,；;])")
CHINESE_NUM = r"零一二三四五六七八九十百\d"


def split_sentences(text: str) -> list:
    """句子切分（修参考工程缺陷）：保留标点、换行强制断句、超长句二次切分。
    偏移相对传入 text（块内）；doc 级坐标由调用方 + 块 offset 换算。"""
    sentences = []
    offset = 0
    for raw_line in text.split("\n"):
        parts = SENT_SPLIT.split(raw_line)
        buf, start = "", offset
        for p in parts:
            buf += p
            if p in "。？！；!?":
                if buf.strip():
                    _emit(sentences, buf, start, start + len(buf))
                buf, start = "", start + len(buf)
        if buf.strip():
            _emit(sentences, buf, start, start + len(buf))
        offset += len(raw_line) + 1
    return sentences


class _S:
    """句子（text + 块内偏移 + 来源页）。"""
    def __init__(self, text, start, end, page=1):
        self.text, self.start, self.end, self.page = text, start, end, page


def _emit(out, text, start, end):
    text = text.strip()
    if not text:
        return
    if len(text) > settings.MAX_SENT_CHARS:
        # 超长句按逗号二次切分（start 偏移按片段长度累计）
        pos = start
        buf = ""
        for piece in SUB_SPLIT.split(text):
            buf += piece
            if len(buf) >= settings.MAX_SENT_CHARS // 2:
                out.append(_S(buf, pos, pos + len(buf)))
                pos += len(buf)
                buf = ""
        if buf:
            out.append(_S(buf, pos, end))
    else:
        out.append(_S(text, start, end))


def _implicit_root(seq: int = 0) -> Section:
    """window/fixed/heuristic 的隐式根 section（设计 §4.1 约定 2）。"""
    return Section(section_id=new_id(), parent_id=None, level=0, heading_text="",
                   heading_path="", seq=seq, token_count=0)


def _mk_chunk(seq, section, heading_path, text, cs, ce, pg_from, pg_to,
              is_tbl=False, strategy=None) -> UnitChunk:
    strategy = strategy or ("table" if is_tbl else "window")
    return UnitChunk(chunk_id=new_id(), seq=seq, section_id=section.section_id,
                     heading_path=heading_path, strategy=strategy, text=text,
                     is_table=1 if is_tbl else 0,
                     chunk_type="table" if is_tbl else "text",
                     char_start=cs, char_end=ce,
                     page_from=pg_from, page_to=pg_to)


def _table_spans(block, off: int, budget: int) -> list:
    """表格特判（设计 §4.6）：超长按 unit_budget 行分组、每片重带表头；
    坐标换算到 doc 级。片 text 为「表头+行组」重构文本（不变量分级口径）。"""
    return [(t, off + cs, off + ce, block.page)
            for t, cs, ce, _ in split_table_block(block.text, budget)]


def split_table_block(text: str, budget: int):
    """表格特判（设计 §4.6）：整表在预算内单独成块（text = 原文，严格区间隔块，
    设计 §5）；超长按 unit_budget 行分组、每片重带表头（片不重叠、无 OVERLAP 边，
    与 V4 上限自洽）；片坐标指向该片数据行的**原文**区间（中间片含组末换行 →
    相邻片无缝相接，设计 §5 分级口径）。空行保留参与行划分——坐标保真，
    含空行的表格（CSV 空行/DOCX 空 cell 行）不得剥行导致 text 与坐标错位。"""
    lines = text.split("\n")
    if not any(l.strip() for l in lines):
        return []
    hi = next(i for i, l in enumerate(lines) if l.strip())  # 表头 = 首个非空行
    header = lines[hi]
    offs, pos = [], 0                                      # 各行原文区间（保真）
    for l in lines:
        offs.append((l, pos, pos + len(l)))
        pos += len(l) + 1
    char_limit = max(int(budget * settings.CHARS_PER_TOKEN), 64)
    body = [offs[i] for i in range(len(lines)) if i != hi]  # 数据行流保序（含空行）
    groups, cur = [], []
    for item in body:
        if cur and (len(header) + 1 + sum(len(x[0]) + 1 for x in cur)
                    + len(item[0])) > char_limit:
            groups.append(cur)
            cur = []
        cur.append(item)
    if cur:
        groups.append(cur)
    if len(groups) <= 1:               # 整表在预算内：原文单片（严格等式恒成立）
        return [(text, 0, len(text), 1)]
    return [(header + "\n" + "\n".join(x[0] for x in g),
             g[0][1], g[-1][2], 1)     # 坐标 = 该片数据行原文区间（不含行尾换行，
            for g in groups]           # 组间换行与 doc_offsets 块间 '\n' 同惯例）


class WindowChunker:
    """句子滑动窗口（设计 §4.4）。size/overlap 为句数；step = size - overlap。"""
    def __init__(self, size: int | None = None, overlap: int | None = None):
        # 未显式传参时，由 token 参数换算句数（平均句长 60 字符近似）
        default_win = max(int(unit_budget("") * settings.CHARS_PER_TOKEN / 60), 2)
        default_ovl = max(int(settings.UNIT_OVERLAP / settings.UNIT_TOKENS * default_win), 0)
        self.size = size if size is not None else default_win
        self.overlap = overlap if overlap is not None else default_ovl

    def split(self, blocks: list[Block]) -> SplitResult:
        root = _implicit_root()
        win, ovl = self.size, self.overlap
        step = max(win - ovl, 1)
        doc_text = "\n".join(b.text for b in blocks)
        sents, spans = [], []
        for b, off in doc_offsets(blocks):
            if b.type == "table":
                for t, cs, ce, pg in _table_spans(b, off, unit_budget("")):
                    spans.append((t, cs, ce, pg, pg, True))   # (text,cs,ce,pg_from,pg_to,is_tbl)
                continue
            for s in split_sentences(b.text):      # 块内偏移 → doc 级坐标
                sents.append(_S(s.text, off + s.start, off + s.end, b.page))
        for i in range(0, len(sents), step):
            window = sents[i:i + win]
            if not window:
                break
            # 窗口块（设计 §5 分级）：text = 覆盖区间的原文切片（跨块时含块间换行；直接拼句子会丢掉换行，
            # 与坐标对不上，被「分块结果必须是全文原文切片」校验拒绝——只有一个标题加一句正文的小文件会走到这里）
            joined = doc_text[window[0].start:window[-1].end]
            if len(joined.strip()) <= 10:
                continue
            spans.append((joined, window[0].start, window[-1].end,
                          window[0].page, window[-1].page, False))
        spans.sort(key=lambda s: s[1])              # 按 doc 坐标排序分配 seq
        chunks = [_mk_chunk(seq=i, section=root, heading_path="",
                            text=s[0], cs=s[1], ce=s[2], pg_from=s[3], pg_to=s[4],
                            is_tbl=s[5])
                  for i, s in enumerate(spans)]
        edges = []
        # OVERLAP 边：相邻窗口共享句子区间（设计 §5）——仅 window 块之间
        for a, b in zip(chunks, chunks[1:]):
            if a.strategy != "window" or b.strategy != "window":
                continue
            shared_start, shared_end = b.char_start, a.char_end
            if shared_end > shared_start and b.char_start <= a.char_end:
                edges.append(Edge(
                    relation_id=new_id(), src_chunk_id=a.chunk_id,
                    dst_kind="chunk", dst_chunk_id=b.chunk_id, relation_type="OVERLAP",
                    payload={"shared_span": [shared_start, shared_end],
                             "shared_len": shared_end - shared_start}))
        return SplitResult(sections=[root], chunks=chunks, overlap_edges=edges,
                           degraded=False,
                           strategy_used={"method": "window", "size": win, "overlap": ovl})


class FixedChunker:
    """定长兜底（设计 §4.5）：无视语义边界，仅 degraded 场景（终点，不再校验）。
    严格区间隔块：text == doc_text[char_start:char_end]（设计 §5 不变量）。"""
    def split(self, blocks: list[Block]) -> SplitResult:
        root = _implicit_root()
        doc_text = "\n".join(b.text for b in blocks)
        offs = doc_offsets(blocks)
        budget = unit_budget("")
        char_limit = max(int(budget * settings.CHARS_PER_TOKEN), 64)
        chunks = []
        pos = 0
        seq = 0
        while pos < len(doc_text):
            end = min(pos + char_limit, len(doc_text))
            pages = [b.page for b, off in offs if off < end and off + len(b.text) >= pos]
            chunks.append(_mk_chunk(
                seq=seq, section=root, heading_path="",
                text=doc_text[pos:end], cs=pos, ce=end,
                pg_from=min(pages, default=1), pg_to=max(pages, default=1),  # 页码映射
                is_tbl=False, strategy="fixed"))
            seq += 1
            pos = end
        return SplitResult(sections=[root], chunks=chunks, overlap_edges=[],
                           degraded=True, strategy_used={"method": "fixed"})


# ═══════════════════ Task 6：heading/heuristic + 质量校验降级循环（设计 §4.2/§4.3/§4.7/§4.8）═══════════════════

import statistics

NUM_PATTERNS = [
    (re.compile(rf"^第[{CHINESE_NUM}]+[章节编]"), 1),
    (re.compile(r"^\d+(?:\.\d+){0,3}[\s、．.]"), None),   # 层级 = 点分段数
    (re.compile(rf"^（[{CHINESE_NUM}]+）"), 3),
    (re.compile(r"^附录[A-Z0-9]"), 1),
]
FORCE_HEADING_NEWLINE = re.compile(rf"(第\s*[{CHINESE_NUM}]+\s*[章节编条])")


def _body_size(blocks) -> float:
    """字号基线 = 中位数（设计 §4.2 v1.1 勘误：鲁棒于多峰分布）。"""
    sizes = [b.font_size for b in blocks if b.font_size]
    return statistics.median(sizes) if sizes else 0.0


class HeadingDetector:
    """标题识别：中文规程编号规范性极强，正则优先于字号（设计 §4.2）。"""

    def infer(self, blocks: list[Block]) -> list[Block]:
        """纯函数（设计 §4.1）：推断结果写入**副本**返回，不改传入 blocks——
        choose_strategy 降级链把同一 blocks 依次喂给多个 chunker，原地改写会
        污染后续策略的输入（§4.10 扩展位的先决条件）。"""
        body_size = _body_size(blocks)
        out = [Block(type=b.type, text=b.text, level=b.level, page=b.page,
                     font_size=b.font_size) for b in blocks]
        for b in out:
            if b.type == "table":
                continue
            if b.level is None:                       # 解析器未直读（PDF/TXT）
                m_level = self._match_pattern(b.text)
                if m_level is not None:
                    b.type, b.level = "heading", m_level
                elif (body_size and b.font_size and b.font_size > body_size * 1.15
                      and len(b.text) < 40):
                    b.type, b.level = "heading", 1    # 字号补充（弱信号 → level 1）
        return out

    @staticmethod
    def _match_pattern(text: str):
        # FORCE 替换意图：剥掉「正文依据第一章…」类前缀粘连。副作用是标题以
        # 「第X章」开头时被顶到第二行、首行为空——故取首个非空行。
        lines = FORCE_HEADING_NEWLINE.sub(r"\n\1", text).split("\n")
        text = next((l.strip() for l in lines if l.strip()), "")
        text = re.sub(r"\s+", "", text)
        for pat, level in NUM_PATTERNS:
            m = pat.match(text)
            if m:
                if level is None:                     # 3.2.1 → 3 段（点数+1）
                    return m.group(0).count(".") + 1
                return level
        return None


def _slide_sents(sents, budget: int, sec, hp, doc_text: str) -> tuple[list[UnitChunk], list[Edge]]:
    """doc 级句子序列滑窗（heading 超长 section 与 heuristic 超长单块共用）。
    窗口块口径（设计 §5 分级）：text=覆盖区间的原文切片（句子拼接会丢掉块间换行与句首空白，
    不再是原文切片），坐标=覆盖区间，strategy='window'；
    相邻窗口记录共享句子区间 OVERLAP 边（设计 §5，与 WindowChunker 同口径）。"""
    win = max(int(budget * settings.CHARS_PER_TOKEN / 60), 2)
    step = max(win - max(int(settings.UNIT_OVERLAP / settings.UNIT_TOKENS * win), 0), 1)
    out: list[UnitChunk] = []
    edges: list[Edge] = []
    prev: UnitChunk | None = None
    for i in range(0, len(sents), step):
        w = sents[i:i + win]
        if not w:
            break
        c = UnitChunk(
            chunk_id=new_id(), seq=len(out), section_id=sec.section_id,
            heading_path=hp, strategy="window",
            text=doc_text[w[0].start:w[-1].end],
            is_table=0, char_start=w[0].start, char_end=w[-1].end,
            page_from=w[0].page, page_to=w[-1].page)
        if prev is not None and c.char_start < prev.char_end:
            edges.append(Edge(
                relation_id=new_id(), src_chunk_id=prev.chunk_id,
                dst_kind="chunk", dst_chunk_id=c.chunk_id, relation_type="OVERLAP",
                payload={"shared_span": [c.char_start, prev.char_end],
                         "shared_len": prev.char_end - c.char_start}))
        out.append(c)
        prev = c
    return out, edges


class HeadingChunker:
    """标题层级切分（设计 §4.2）：heading 栈 → section 树；section 级碎片合并；
    超长 section 内部滑窗（块 strategy='window'，设计 §4.1 约定 1）。
    v1.1：text 纯原文 + doc 级坐标；碎片合并同步更新 heading_path 与父 token_count。"""

    def split(self, blocks: list[Block]) -> SplitResult:
        blocks = HeadingDetector().infer(blocks)
        doc_text = "\n".join(b.text for b in blocks)
        root = Section(section_id=new_id(), parent_id=None, level=0, heading_text="",
                       heading_path="", seq=0)
        sections: list[Section] = [root]
        chunks: list[UnitChunk] = []
        overlap_edges: list[Edge] = []
        stack: list[tuple[int, Section]] = [(0, root)]
        seq_counter = 0
        section_seq = 1
        current: Section = root
        pending: list[tuple[Block, int]] = []

        def flush(section: Section):
            nonlocal seq_counter
            if not pending:
                return
            hp = section.heading_path
            budget = unit_budget(hp)
            # (text, cs, ce, pg_from, pg_to, is_tbl, is_window, chunk_id)
            # chunk_id 透传：window 块沿用 _slide_sents 内建 id，使 OVERLAP 边
            # 引用与最终 chunk 一致（其余块构造时 new_id()）
            spans = []
            for b, off in pending:
                if b.type == "table":
                    for t, cs, ce, pg in _table_spans(b, off, budget):
                        spans.append((t, cs, ce, pg, pg, True, False, None))
                else:    # 严格区间隔块：text == doc_text[cs:ce]
                    spans.append((b.text, off, off + len(b.text), b.page, b.page,
                                  False, False, None))
            body_tokens = sum(count_tokens(s[0]) for s in spans if not s[5])  # 排除表格片
            if body_tokens > budget:   # 超长 section：doc 级句子滑窗（共用内核）
                sents = [_S(x.text, off + x.start, off + x.end, b.page)
                         for b, off in pending if b.type != "table"
                         for x in split_sentences(b.text)]
                win_chunks, win_edges = _slide_sents(sents, budget, section, hp, doc_text)
                overlap_edges.extend(win_edges)
                spans = [s for s in spans if s[5]] + [
                    (c.text, c.char_start, c.char_end, c.page_from, c.page_to,
                     False, True, c.chunk_id) for c in win_chunks]
            spans.sort(key=lambda s: s[1])
            for t, cs, ce, pg_f, pg_t, is_tbl, is_win, cid in spans:
                strategy = "table" if is_tbl else ("window" if is_win else "heading")
                chunks.append(UnitChunk(
                    chunk_id=cid or new_id(), seq=seq_counter,
                    section_id=section.section_id,
                    heading_path=hp, strategy=strategy, text=t,
                    is_table=1 if is_tbl else 0, char_start=cs, char_end=ce,
                    page_from=pg_f, page_to=pg_t))
                seq_counter += 1
            section.token_count = body_tokens
            pending.clear()

        for b, off in doc_offsets(blocks):
            if b.type == "heading" and b.level:
                flush(current)
                while stack and stack[-1][0] >= b.level:
                    stack.pop()
                parent = stack[-1][1]
                hp = (parent.heading_path + " > " if parent.heading_path else "") + b.text
                sec = Section(section_id=new_id(), parent_id=parent.section_id,
                              level=b.level, heading_text=b.text, heading_path=hp,
                              seq=section_seq)
                section_seq += 1
                sections.append(sec)
                stack.append((b.level, sec))
                current = sec
            else:
                pending.append((b, off))
        flush(current)
        # section 级碎片合并（设计 §4.2）：< MIN_SECTION_TOKENS 的非根 section 并入父节
        # v1.1 修正：同步更新 chunk.heading_path 为父路径、父 token_count 累加。
        # 合并目标按路径压缩取「存活祖先」——父可能已先被并入更上层，直接挂父会留下
        # 指向已删 section 的悬空引用（PG FK 完整性）
        by_id = {s.section_id: s for s in sections}
        merged_ids = set()

        def alive_ancestor(sid: str) -> str:
            while sid in merged_ids:
                sid = by_id[sid].parent_id       # root 永不合并，循环必终止于存活节
            return sid

        for s in sections:
            if s.level > 0 and s.token_count < settings.MIN_SECTION_TOKENS and s.parent_id:
                parent = by_id[alive_ancestor(s.parent_id)]
                for c in chunks:
                    if c.section_id == s.section_id:
                        c.section_id = parent.section_id
                        c.heading_path = parent.heading_path
                parent.token_count += s.token_count
                merged_ids.add(s.section_id)
        # 树的重连不止迁 chunk：「parent 指向已合并 section」的**存活**子节也必须
        # 重挂存活祖先（同 chunk 处理逻辑），否则其 parent_id 悬空 → PG FK 违规
        # （三层标题 + 中间碎片节的规程文档必然触发）
        for s in sections:
            if s.parent_id and s.parent_id in merged_ids:
                s.parent_id = alive_ancestor(s.parent_id)
        sections = [s for s in sections if s.section_id not in merged_ids]
        # 幽灵段清除：heading_path 恒等于「存活父链拼接」（设计 §2.2 语义）——
        # 合并删除中间层后重写保留后代的路径文本，使其与 parent_id 结构一致
        # （/chunks、/relations 导出的树不自相矛盾）。沿 parent 链重建而非按
        # level 切分字符串：heading 允许跳级（段数 ≠ level）；未发生合并时
        # 重建结果与原值相同（幂等，root 空标题不入段）
        def chain_path(s: Section) -> str:
            parts = [s.heading_text]
            cur = s
            while cur.parent_id is not None:
                cur = by_id[cur.parent_id]
                parts.append(cur.heading_text)
            parts.reverse()
            return " > ".join(p for p in parts if p)
        for s in sections:
            s.heading_path = chain_path(s)
        sec_path = {s.section_id: s.heading_path for s in sections}
        for c in chunks:
            if c.section_id in sec_path:
                c.heading_path = sec_path[c.section_id]
        return SplitResult(sections=sections, chunks=chunks,
                           overlap_edges=overlap_edges,
                           degraded=False, strategy_used={"method": "heading"})


# ── heuristic 策略（设计 §4.3，v1.1 新增）──

BOUNDARY_SCORES = {"page_change": 100, "numbered_line": 90, "section_mark": 85,
                   "short_emph": 70, "blank_run": 40}
NUM_LINE = re.compile(r"^\d+(?:\.\d+){0,3}[\s、．.]")
CN_PAREN = re.compile(rf"^（[{CHINESE_NUM}]+）")
SECTION_MARK = re.compile(rf"^第[{CHINESE_NUM}]+[章节编]")


def _boundary_score(prev: Block, cur: Block, body: float) -> int:
    """相邻 block 边界优先级分（设计 §4.3；量级参考 WeKnora patterns.go）。
    page_change 仅对有分页信息的源（PDF/DOCX）生效——TXT/MD 恒同页不触发。"""
    text = cur.text.strip()
    score = 0
    if cur.page != prev.page:
        score = BOUNDARY_SCORES["page_change"]
    if len(text) < 40 and (NUM_LINE.match(text) or CN_PAREN.match(text)):
        score = max(score, BOUNDARY_SCORES["numbered_line"])
    if SECTION_MARK.match(text):
        score = max(score, BOUNDARY_SCORES["section_mark"])
    if len(text) < 40 and body and cur.font_size and cur.font_size > body * 1.15:
        score = max(score, BOUNDARY_SCORES["short_emph"])
    if not text:
        score = max(score, BOUNDARY_SCORES["blank_run"])
    return score


class HeuristicChunker:
    """排版边界启发式切分（设计 §4.3，v1.1 新增）：block 间打分 + 贪心装箱 +
    编号边界建浅 section 树（level 复用 HeadingDetector 推导）。
    有效边界 < 2 → 返回空结果（快速门槛，降级链跳过本层）。"""

    def split(self, blocks: list[Block]) -> SplitResult:
        body = _body_size(blocks)
        offs = doc_offsets(blocks)
        root = _implicit_root()
        groups: list[list[tuple[Block, int]]] = []
        for i, (b, off) in enumerate(offs):
            if i == 0 or _boundary_score(blocks[i - 1], b, body) > 0:
                groups.append([(b, off)])
            else:
                groups[-1].append((b, off))
        if len(groups) < 2:                  # 有效边界 < 2：层无效（设计 §4.9）
            return SplitResult(sections=[], chunks=[], overlap_edges=[],
                               degraded=False, strategy_used={"method": "heuristic"})
        doc_text = "\n".join(b.text for b in blocks)
        sections, chunks = [root], []
        overlap_edges: list[Edge] = []
        stack: list[tuple[int, Section]] = [(0, root)]
        seq_counter, section_seq = 0, 1
        min_keep = settings.UNIT_TOKENS // 4
        for gi, group in enumerate(groups):
            head = group[0][0].text.strip()
            if gi == 0:                      # 首组（文档头到首个边界）：挂根、无标题
                sec = root
            else:
                level = HeadingDetector._match_pattern(head) or 1
                while stack and stack[-1][0] >= level:
                    stack.pop()
                parent = stack[-1][1]
                hp = (parent.heading_path + " > " if parent.heading_path else "") + head[:64]
                sec = Section(section_id=new_id(), parent_id=parent.section_id,
                              level=level, heading_text=head[:64], heading_path=hp,
                              seq=section_seq)
                section_seq += 1
                sections.append(sec)
                stack.append((level, sec))
            hp = sec.heading_path
            budget = unit_budget(hp)

            def _emit_buf(buf):
                nonlocal seq_counter
                if not buf:
                    return
                cs, ce = buf[0][1], buf[-1][1] + len(buf[-1][0].text)
                pages = [b.page for b, _ in buf]
                chunks.append(UnitChunk(          # 严格区间隔块：text == doc_text[cs:ce]
                    chunk_id=new_id(), seq=seq_counter, section_id=sec.section_id,
                    heading_path=hp, strategy="heuristic", text=doc_text[cs:ce],
                    is_table=0, char_start=cs, char_end=ce,
                    page_from=min(pages), page_to=max(pages)))
                seq_counter += 1

            buf: list[tuple[Block, int]] = []
            for b, off in group:
                if b.type == "table":             # 表格原子特判（设计 §4.6）
                    _emit_buf(buf)
                    buf = []
                    for t, cs, ce, pg in _table_spans(b, off, budget):
                        chunks.append(UnitChunk(
                            chunk_id=new_id(), seq=seq_counter, section_id=sec.section_id,
                            heading_path=hp, strategy="table", text=t, is_table=1,
                            char_start=cs, char_end=ce, page_from=pg, page_to=pg))
                        seq_counter += 1
                    continue
                if count_tokens(b.text) > budget:  # 超长单块：委托句子滑窗（设计 §4.3）
                    _emit_buf(buf)
                    buf = []
                    sents = [_S(x.text, off + x.start, off + x.end, b.page)
                             for x in split_sentences(b.text)]
                    slid, slid_edges = _slide_sents(sents, budget, sec, hp, doc_text)
                    overlap_edges.extend(slid_edges)
                    for c in slid:
                        c.seq = seq_counter
                        chunks.append(c)
                        seq_counter += 1
                    continue
                buf_tokens = count_tokens(
                    doc_text[buf[0][1]:buf[-1][1] + len(buf[-1][0].text)]) if buf else 0
                if buf and buf_tokens >= min_keep and buf_tokens + count_tokens(b.text) > budget:
                    _emit_buf(buf)
                    buf = []
                buf.append((b, off))
            _emit_buf(buf)
            sec.token_count = sum(count_tokens(c.text) for c in chunks
                                  if c.section_id == sec.section_id and not c.is_table)
        return SplitResult(sections=sections, chunks=chunks,
                           overlap_edges=overlap_edges,
                           degraded=False, strategy_used={"method": "heuristic"})


# ── 碎片合并与质量校验（设计 §4.7/§4.8，v1.1 新增）──

def coalesce_chunks(chunks: list[UnitChunk]) -> list[UnitChunk]:
    """碎片合并（层内后处理）：三条件**同时**满足才并——位置相接（严格相等或恰隔
    一个块间换行符；window 相邻窗口因区间重叠天然不满足，自动排除）+ 同 section +
    合并后不超 unit_budget。触发阈值：任一侧 tokens < UNIT_TOKENS/8（推导值，不设
    env）；表格块原子不参与。"""
    tiny = max(settings.UNIT_TOKENS // 8, 1)
    out: list[UnitChunk] = []
    for c in chunks:
        if out:
            p = out[-1]
            gap = c.char_start - p.char_end
            if (p.is_table == 0 and c.is_table == 0
                    and gap in (0, 1)                   # 1 = doc_offsets 块间 '\n'
                    and p.section_id == c.section_id
                    and (count_tokens(p.text) < tiny or count_tokens(c.text) < tiny)
                    and count_tokens(p.text) + count_tokens(c.text)
                    <= unit_budget(p.heading_path)):
                out[-1] = UnitChunk(
                    chunk_id=p.chunk_id, seq=p.seq, section_id=p.section_id,
                    heading_path=p.heading_path, strategy=p.strategy,
                    text=p.text + ("\n" if gap else "") + c.text, is_table=0,
                    chunk_type=p.chunk_type, metadata=p.metadata,
                    char_start=p.char_start, char_end=c.char_end,
                    page_from=p.page_from, page_to=c.page_to)
                continue
        out.append(c)
    return out


def validate_split(result: SplitResult) -> list[str]:
    """切分质量校验（设计 §4.8 四谓词，token 口径）：返回 violations（空=通过）。
    V3 作用于 coalesce 之后的 chunks（调用方保证顺序：切分 → 合并 → 校验）。"""
    chunks = result.chunks
    budget = settings.UNIT_TOKENS
    tiny = max(budget // 8, 1)
    if not chunks:
        return ["V1:空结果"]
    if len(chunks) == 1 and count_tokens(chunks[0].text) > 2 * budget:
        return ["V2:整文档坍缩"]
    non_tail = chunks[:-1]
    tinies = [c for c in non_tail if count_tokens(c.text) < tiny]
    if non_tail and len(tinies) > 2 and len(tinies) / len(non_tail) > 0.25:
        return ["V3:碎片过多"]
    if max(count_tokens(c.text) for c in chunks) > 2 * budget:
        return ["V4:尺寸越界"]
    return []


# ── 注册表与降级循环（设计 §4.8/§4.9）──

CHUNK_STRATEGIES = {
    "heading": HeadingChunker,
    "heuristic": HeuristicChunker,
    "window": WindowChunker,
    "fixed": FixedChunker,
}
STRATEGY_CHAIN = ["heading", "heuristic", "window", "fixed"]


def _build(method: str, conf: dict):
    """按策略构造 chunker；window 透传 size/overlap（句数语义）。"""
    if method == "window":
        kwargs = {k: conf[k] for k in ("size", "overlap") if conf.get(k) is not None}
        return WindowChunker(**kwargs)
    return CHUNK_STRATEGIES[method]()


def _fast_skip(method: str, blocks) -> bool:
    """前置快速门槛（设计 §4.9）：跳过注定失败的试切，省一次全量切分。
    heading「命中 section ≥ 2」；heuristic「有效边界 ≥ 2」。"""
    if method == "heading":
        probe = HeadingDetector().infer(blocks)   # infer 自建副本，无输入污染
        return sum(1 for b in probe if b.type == "heading") < 2
    if method == "heuristic":
        body = _body_size(blocks)
        return sum(1 for p, c in zip(blocks, blocks[1:])
                   if _boundary_score(p, c, body) > 0) < 2
    return False


def choose_strategy(blocks, requested=None, default=None):
    """候选序循环（设计 §4.8/§4.9）：试切 → 碎片合并 → 质量校验，**首个通过者生效**。
    - 自动推断候选序 = STRATEGY_CHAIN；显式指定候选序 = [指定, 其后全部]
      （显式指定不豁免校验——指定是意图，校验器守底线，设计 §4.8）；
    - fixed 是链终点，不再校验（生效即 chunking_degraded，violations 落快照）；
    - fallback_from = 首个未生效候选（含快速门槛跳过），降级轨迹完整可溯。
    返回 (SplitResult, strategy_used)。"""
    conf = requested or default or {}
    wanted = conf.get("method")
    source = ("explicit" if (requested and wanted)
              else "default" if (default and wanted) else "auto")
    if wanted in CHUNK_STRATEGIES:
        chain = [wanted] + [m for m in STRATEGY_CHAIN
                            if STRATEGY_CHAIN.index(m) > STRATEGY_CHAIN.index(wanted)]
    else:
        chain = list(STRATEGY_CHAIN)
    fallback_from, last_violations = None, []
    for method in chain:
        if method != "fixed" and _fast_skip(method, blocks):
            fallback_from = fallback_from or method      # 跳过也计入降级轨迹
            continue
        chunker = _build(method, conf)
        result = chunker.split(blocks)
        result.chunks = coalesce_chunks(result.chunks)
        violations = [] if method == "fixed" else validate_split(result)
        if not violations:
            used = {"method": method, "source": source, "fallback_from": fallback_from,
                    "validation": {"passed": True, "violations": []}}
            if hasattr(chunker, "size"):                 # window 参数快照
                used["window"] = {"size": chunker.size, "overlap": chunker.overlap}
                # 顶层同名冗余：无参 reindex 将快照整体回灌 _build（只读顶层
                # size/overlap），顶层带参才能复现原切分（可再入，设计 §4.9）
                used["size"], used["overlap"] = chunker.size, chunker.overlap
            if method == "fixed":                        # 终点兜底生效
                used["validation"] = {"passed": False,
                                      "violations": last_violations or ["V0:全链降级到fixed"]}
            return result, used
        fallback_from = fallback_from or method
        last_violations = violations
    result = FixedChunker().split(blocks)                # 防御性兜底（理论不可达）
    result.chunks = coalesce_chunks(result.chunks)
    return result, {"method": "fixed", "source": source, "fallback_from": fallback_from,
                    "validation": {"passed": False, "violations": last_violations}}
